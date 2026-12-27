import { Inject, Injectable } from '@nestjs/common';
import { Category, CategoryGroup, ExpenseType, Prisma } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import {
  isRecordMissing,
  isUniqueConflict,
  USER_NAME_KEY_FIELDS,
} from '../../common/prisma-errors.js';
import {
  isRowLockBusy,
  ROW_LOCK_TRANSACTION_OPTIONS,
  setLockTimeout,
} from '../../common/row-lock.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { MissingUserContextError } from '../../prisma/user-scope.js';
import { RequestContext } from '../../request-context/request-context.js';
import {
  CategoryBusyError,
  CategoryGroupMissingError,
  CategoryGroupNameTakenError,
  CategoryMissingError,
  CategoryNameTakenError,
} from './categories.errors.js';

/** The scoped client inside an interactive `$transaction`. */
type ScopedTransaction = Parameters<
  Parameters<PrismaService['$transaction']>[0]
>[0];

/** The scoped client, or the scoped client inside an interactive `$transaction`. */
type ScopedClient = PrismaService | ScopedTransaction;

/** How a lock holds a row: written, or only kept from being deleted. */
const LockMode = { UPDATE: 'UPDATE', KEY_SHARE: 'KEY SHARE' } as const;

/**
 * The fields of the constraint that keeps a category name unique in its group,
 * as `uniqueFieldsOf` names them (D-75).
 */
const GROUP_NAME_KEY_FIELDS = 'userId, groupId, nameKey';

/** Rows to lock in one mode: `FOR UPDATE`, or `FOR KEY SHARE` for a target. */
interface LockRequest {
  ids: string[];
  mode: (typeof LockMode)[keyof typeof LockMode];
  /** Only the rows still in this group, for the categories of a group. */
  groupId?: string;
}

/** A category as its lock reads it. */
interface LockedCategory extends CategorySide {
  nameKey: string;
}

/** A category and the side of its group (D-74). */
export interface CategorySide {
  id: string;
  groupId: string;
  name: string;
  isIncome: boolean;
}

/** What points to a category: the counts of a deletion (D-29, D-95). */
export interface ReferenceCounts {
  transactions: number;
  monthlyBudgets: number;
  payees: number;
  ruleActions: number;
  templateMappings: number;
}

/** A category nothing points to. */
export const NO_REFERENCES: ReferenceCounts = {
  transactions: 0,
  monthlyBudgets: 0,
  payees: 0,
  ruleActions: 0,
  templateMappings: 0,
};

/**
 * A deletion inside its database transaction: the categories it deletes and
 * its target, as read in that transaction, and its writes.
 */
export interface CategoryDeletion {
  /** The categories the deletion deletes. */
  categories: CategorySide[];
  /** The target as read; null when missing, undefined when none was asked. */
  target: CategorySide | null | undefined;
  /** What points to each of the categories, by category id. */
  countReferences(): Promise<Map<string, ReferenceCounts>>;
  /**
   * Moves what points to the categories to the target, or with no target
   * clears the transactions and payee defaults and removes the rule actions
   * and template mappings; deletes their monthly budgets (D-29, D-76, D-95).
   * Answers the counts of what it moved or removed.
   */
  moveReferences(targetId: string | null): Promise<ReferenceCounts>;
  /** Deletes the categories, once nothing points to them. */
  deleteCategories(): Promise<void>;
}

/** A group deletion inside its database transaction (D-77). */
export interface GroupDeletion extends CategoryDeletion {
  group: CategoryGroup;
  /** Deletes the group, once its categories are deleted. */
  deleteGroup(): Promise<void>;
}

/** What creating a group writes. */
export interface NewCategoryGroup {
  name: string;
  nameKey: string;
  isIncome: boolean;
}

/** What creating a category writes. */
export interface NewCategory {
  groupId: string;
  name: string;
  nameKey: string;
  expenseType: ExpenseType | null;
}

/**
 * Category groups and categories in the database. The only class of the
 * module that talks to Prisma: it checks no request and throws no HTTP
 * error; of the rules it holds only how a deletion writes (its order, and
 * what goes with no target, D-76, D-95). Ids come in lower case, as
 * `idSchema` gives them: the locks are ordered and matched as strings.
 * Every model query goes through the scoped client, which adds the user of
 * the request context (D-48); a create names `userId` only because Prisma's
 * types ask for it, and the extension sets it anyway. Raw SQL, which the
 * extension does not see, reads the user from the context and filters on it
 * here, and each raw query has its own isolation test (D-130).
 */
@Injectable()
export class CategoriesRepository {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly cls: ClsService<RequestContext>,
  ) {}

  /** The user of the request context (D-128). */
  private userId(operation: string): string {
    const userId = this.cls.get('userId');
    if (!userId)
      throw new MissingUserContextError(Prisma.ModelName.Category, operation);
    return userId;
  }

  /** Throws CategoryGroupNameTakenError when the name key is taken (D-110). */
  async createGroup(input: NewCategoryGroup): Promise<CategoryGroup> {
    try {
      return await this.prisma.categoryGroup.create({
        data: { userId: this.userId('createGroup'), ...input },
      });
    } catch (error) {
      if (
        isUniqueConflict(
          error,
          Prisma.ModelName.CategoryGroup,
          USER_NAME_KEY_FIELDS,
        )
      ) {
        throw new CategoryGroupNameTakenError();
      }
      throw error;
    }
  }

  /** The group, or null if the user has no group with this id. */
  findGroup(id: string): Promise<CategoryGroup | null> {
    return this.prisma.categoryGroup.findUnique({ where: { id } });
  }

  /** The group that holds the category, or null if the category is gone. */
  findGroupOf(categoryId: string): Promise<CategoryGroup | null> {
    return readGroupOf(this.prisma, categoryId);
  }

  /**
   * Throws CategoryNameTakenError when the group already has the name key
   * (D-75, D-110).
   */
  async createCategory(input: NewCategory): Promise<Category> {
    try {
      return await this.prisma.category.create({
        data: { userId: this.userId('createCategory'), ...input },
      });
    } catch (error) {
      if (isCategoryNameConflict(error)) throw new CategoryNameTakenError();
      throw error;
    }
  }

  /**
   * Throws CategoryGroupNameTakenError when the name key is taken (D-110),
   * CategoryGroupMissingError when another write deleted the group meanwhile.
   */
  async updateGroup(
    id: string,
    data: { name: string; nameKey: string },
  ): Promise<CategoryGroup> {
    try {
      return await this.prisma.categoryGroup.update({ where: { id }, data });
    } catch (error) {
      if (
        isUniqueConflict(
          error,
          Prisma.ModelName.CategoryGroup,
          USER_NAME_KEY_FIELDS,
        )
      ) {
        throw new CategoryGroupNameTakenError();
      }
      if (isRecordMissing(error)) throw new CategoryGroupMissingError();
      throw error;
    }
  }

  /** The category, or null if the user has no category with this id. */
  findCategory(id: string): Promise<Category | null> {
    return this.prisma.category.findUnique({ where: { id } });
  }

  /**
   * Changes a category; throws CategoryNameTakenError when its group, the
   * new one if it moves, already has the name key (D-75, D-110), and
   * CategoryMissingError when another write deleted it meanwhile, and
   * CategoryBusyError when the database aborted it to break a deadlock.
   */
  async updateCategory(
    id: string,
    data: {
      name?: string;
      nameKey?: string;
      groupId?: string;
      expenseType?: ExpenseType | null;
    },
  ): Promise<Category> {
    try {
      return await this.prisma.category.update({ where: { id }, data });
    } catch (error) {
      if (isCategoryNameConflict(error)) throw new CategoryNameTakenError();
      if (isRecordMissing(error)) throw new CategoryMissingError();
      // A move locks the category, then its new group through the foreign
      // key: against a group deletion that holds the group and wants the
      // category as its target, the database may abort the move instead.
      if (isRowLockBusy(error)) throw new CategoryBusyError();
      throw error;
    }
  }

  /** The category with the side of its group, or null if the user has none with this id. */
  findCategorySide(id: string): Promise<CategorySide | null> {
    return readSide(this.prisma, id);
  }

  /** What points to each of the categories (D-29, D-95), by category id. */
  countReferences(ids: string[]): Promise<Map<string, ReferenceCounts>> {
    return countReferences(this.prisma, ids);
  }

  /**
   * Runs `work` in one database transaction that first locks the category to
   * delete (`FOR UPDATE`) and the target (`FOR KEY SHARE`), in order of id:
   * the category lock (categories.md § Concurrent writes). A write that
   * points to the category holds `FOR KEY SHARE` on it through its foreign
   * key until it commits, so the deletion waits for it and then moves it; one
   * that comes later waits for the deletion and fails on the foreign key. The
   * target can still be written, not deleted; two crossed deletions queue on
   * the lower id. Throws CategoryMissingError when the user has no such
   * category, CategoryBusyError when the lock wait runs out (D-139, D-140).
   */
  async withCategoryDeletion<T>(
    id: string,
    target: string | null,
    work: (deletion: CategoryDeletion) => Promise<T>,
  ): Promise<T> {
    const userId = this.userId('withCategoryDeletion');
    return this.locking(async (tx) => {
      const wanted: LockRequest[] = [{ ids: [id], mode: LockMode.UPDATE }];
      if (target !== null && target !== id) {
        wanted.push({ ids: [target], mode: LockMode.KEY_SHARE });
      }
      const locked = await lockInOrder(tx, userId, wanted);
      const category = locked.get(id);
      if (!category) throw new CategoryMissingError();
      const targetSide =
        target === null ? undefined : (locked.get(target) ?? null);
      return work(deletionIn(tx, [category], targetSide));
    });
  }

  /**
   * Runs `work` in one database transaction that first locks the group
   * (`FOR UPDATE`, so no category is created in it or moved into it
   * meanwhile), then its categories (`FOR UPDATE`) and the target (`FOR KEY
   * SHARE`) in order of id; a category moved out of the group in between is
   * left out. Throws CategoryGroupMissingError when the user has no such
   * group, CategoryBusyError when the lock wait runs out.
   */
  async withGroupDeletion<T>(
    groupId: string,
    target: string | null,
    work: (deletion: GroupDeletion) => Promise<T>,
  ): Promise<T> {
    const userId = this.userId('withGroupDeletion');
    return this.locking(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "CategoryGroup"
        WHERE "id" = ${groupId}::uuid AND "userId" = ${userId}::uuid
        FOR UPDATE`;
      if (rows.length === 0) throw new CategoryGroupMissingError();
      const group = await tx.categoryGroup.findUniqueOrThrow({
        where: { id: rows[0].id },
      });
      const inGroup = await tx.category.findMany({
        where: { groupId: group.id },
        select: { id: true },
      });
      const ids = inGroup.map((c) => c.id).filter((id) => id !== target);
      const wanted: LockRequest[] = [
        { ids, mode: LockMode.UPDATE, groupId: group.id },
      ];
      if (target !== null)
        wanted.push({ ids: [target], mode: LockMode.KEY_SHARE });
      const locked = await lockInOrder(tx, userId, wanted);
      const categories = [...locked.values()]
        .filter((c) => c.id !== target)
        .sort((a, b) => (a.nameKey < b.nameKey ? -1 : 1));
      const targetSide =
        target === null ? undefined : (locked.get(target) ?? null);
      return work({
        ...deletionIn(tx, categories, targetSide),
        group,
        deleteGroup: async () => {
          await tx.categoryGroup.delete({ where: { id: group.id } });
        },
      });
    });
  }

  /**
   * Runs `work` in an interactive transaction whose lock waits are bounded by
   * ROW_LOCK_TIMEOUT_MS (`SET LOCAL lock_timeout`); a wait that runs out, a
   * transaction that cannot start or finish in time, or one the database
   * aborts to break a deadlock (D-141), writes nothing and throws
   * CategoryBusyError (src/common/row-lock.ts).
   */
  private async locking<T>(
    work: (tx: ScopedTransaction) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw(setLockTimeout());
        return work(tx);
      }, ROW_LOCK_TRANSACTION_OPTIONS);
    } catch (error) {
      if (isRowLockBusy(error)) throw new CategoryBusyError();
      throw error;
    }
  }

  /** The categories of a group, by name ignoring case. */
  findCategoriesOf(groupId: string): Promise<Category[]> {
    return this.prisma.category.findMany({
      where: { groupId },
      orderBy: { nameKey: 'asc' },
    });
  }

  /** Every group of the user, by name ignoring case. */
  findGroups(): Promise<CategoryGroup[]> {
    return this.prisma.categoryGroup.findMany({ orderBy: { nameKey: 'asc' } });
  }

  /** Every category of the user, by name ignoring case. */
  findCategories(): Promise<Category[]> {
    return this.prisma.category.findMany({ orderBy: { nameKey: 'asc' } });
  }
}

/**
 * Locks the categories of `requests` in order of id, each in the mode of its
 * request, with as few statements as the order allows: consecutive ids of
 * one mode go in one `SELECT … ORDER BY "id" FOR …`. Two writes that lock the
 * same rows, even in different modes, then queue on the first of them and
 * cannot deadlock (D-139). Raw SQL, which the extension does not scope: it
 * filters on `userId`, so another user's category is never locked nor waited
 * for, and is missing like one that does not exist (D-130). Answers the rows
 * found, by id, with the side of their group. The side comes from a subquery,
 * not a join: when a row waited for its lock, PostgreSQL checks the row as
 * the other write left it, and a join would keep the group it read before,
 * so a category moved meanwhile would be missing.
 */
async function lockInOrder(
  tx: ScopedTransaction,
  userId: string,
  requests: LockRequest[],
): Promise<Map<string, LockedCategory>> {
  const each = requests
    .flatMap((r) => r.ids.map((id) => ({ ...r, id })))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const batches: {
    ids: string[];
    mode: LockRequest['mode'];
    groupId?: string;
  }[] = [];
  for (const row of each) {
    const last = batches.at(-1);
    if (last && last.mode === row.mode && last.groupId === row.groupId) {
      last.ids.push(row.id);
    } else {
      batches.push({ ids: [row.id], mode: row.mode, groupId: row.groupId });
    }
  }
  const locked = new Map<string, LockedCategory>();
  for (const batch of batches) {
    const lock =
      batch.mode === LockMode.UPDATE
        ? Prisma.sql`FOR UPDATE OF c`
        : Prisma.sql`FOR KEY SHARE OF c`;
    const inGroup = batch.groupId
      ? Prisma.sql`AND c."groupId" = ${batch.groupId}::uuid`
      : Prisma.empty;
    const rows = await tx.$queryRaw<LockedCategory[]>`
      SELECT c."id", c."groupId", c."name", c."nameKey",
        (SELECT g."isIncome" FROM "CategoryGroup" g
          WHERE g."userId" = c."userId" AND g."id" = c."groupId") AS "isIncome"
      FROM "Category" c
      WHERE c."userId" = ${userId}::uuid
        AND c."id" = ANY(${batch.ids}::uuid[])
        ${inGroup}
      ORDER BY c."id"
      ${lock}`;
    for (const row of rows) locked.set(row.id, row);
  }
  return locked;
}

/**
 * The group that holds the category when the query runs, or null if the
 * category is gone. It looks for the category, not for the group id an
 * earlier read gave: another request can move the category and delete that
 * group in between. One statement sees one state, where a category always
 * has its group.
 */
function readGroupOf(
  client: ScopedClient,
  categoryId: string,
): Promise<CategoryGroup | null> {
  return client.categoryGroup.findFirst({
    where: { categories: { some: { id: categoryId } } },
  });
}

/** A category with the side of its group, read through `client`. */
async function readSide(
  client: ScopedClient,
  id: string,
): Promise<CategorySide | null> {
  const category = await client.category.findUnique({ where: { id } });
  if (!category) return null;
  const group = await readGroupOf(client, id);
  if (!group) return null;
  return {
    id: category.id,
    groupId: group.id,
    name: category.name,
    isIncome: group.isIncome,
  };
}

/**
 * The writes of a deletion of `categories` in the transaction `tx`, in the
 * order the foreign keys need (categories.md § Deleting a category):
 * transactions and payee defaults first, which restrict the deletion of the
 * category (D-127); then rule actions and template mappings, moved or
 * removed, and monthly budgets, deleted, explicitly rather than by the
 * cascade of the schema, so the counts come from the writes themselves;
 * the categories last.
 */
function deletionIn(
  tx: ScopedClient,
  categories: CategorySide[],
  target: CategorySide | null | undefined,
): CategoryDeletion {
  const ids = categories.map((c) => c.id);
  const ofCategories = { categoryId: { in: ids } };
  return {
    categories,
    target,
    countReferences: () => countReferences(tx, ids),
    moveReferences: async (targetId) => {
      const transactions = await tx.transaction.updateMany({
        where: ofCategories,
        data: { categoryId: targetId },
      });
      const payees = await tx.payee.updateMany({
        where: { defaultCategoryId: { in: ids } },
        data: { defaultCategoryId: targetId },
      });
      // With no target a "set category" action is removed, never turned into
      // "set uncategorised"; its rule stays (D-76). The same for a mapping,
      // whose bank value then maps to nothing (D-95).
      const ruleActions =
        targetId === null
          ? await tx.ruleAction.deleteMany({ where: ofCategories })
          : await tx.ruleAction.updateMany({
              where: ofCategories,
              data: { categoryId: targetId },
            });
      const templateMappings =
        targetId === null
          ? await tx.importTemplateCategoryMapping.deleteMany({
              where: ofCategories,
            })
          : await tx.importTemplateCategoryMapping.updateMany({
              where: ofCategories,
              data: { categoryId: targetId },
            });
      // Deleted, never added to the target's own budget (D-29).
      const monthlyBudgets = await tx.monthlyBudget.deleteMany({
        where: ofCategories,
      });
      return {
        transactions: transactions.count,
        monthlyBudgets: monthlyBudgets.count,
        payees: payees.count,
        ruleActions: ruleActions.count,
        templateMappings: templateMappings.count,
      };
    },
    deleteCategories: async () => {
      await tx.category.deleteMany({ where: { id: { in: ids } } });
    },
  };
}

/**
 * What points to each of the categories, through the scoped client (one
 * `groupBy` per model, D-48); a category nothing points to is missing.
 */
async function countReferences(
  client: ScopedClient,
  ids: string[],
): Promise<Map<string, ReferenceCounts>> {
  const [transactions, monthlyBudgets, payees, ruleActions, templateMappings] =
    await Promise.all([
      client.transaction.groupBy({
        by: ['categoryId'],
        where: { categoryId: { in: ids } },
        _count: { _all: true },
      }),
      client.monthlyBudget.groupBy({
        by: ['categoryId'],
        where: { categoryId: { in: ids } },
        _count: { _all: true },
      }),
      client.payee.groupBy({
        by: ['defaultCategoryId'],
        where: { defaultCategoryId: { in: ids } },
        _count: { _all: true },
      }),
      client.ruleAction.groupBy({
        by: ['categoryId'],
        where: { categoryId: { in: ids } },
        _count: { _all: true },
      }),
      client.importTemplateCategoryMapping.groupBy({
        by: ['categoryId'],
        where: { categoryId: { in: ids } },
        _count: { _all: true },
      }),
    ]);
  const counts = new Map<string, ReferenceCounts>();
  const add = (
    id: string | null,
    key: keyof ReferenceCounts,
    n: number,
  ): void => {
    if (id === null) return;
    counts.set(id, { ...(counts.get(id) ?? NO_REFERENCES), [key]: n });
  };
  for (const r of transactions)
    add(r.categoryId, 'transactions', r._count._all);
  for (const r of monthlyBudgets) {
    add(r.categoryId, 'monthlyBudgets', r._count._all);
  }
  for (const r of payees) add(r.defaultCategoryId, 'payees', r._count._all);
  for (const r of ruleActions) add(r.categoryId, 'ruleActions', r._count._all);
  for (const r of templateMappings) {
    add(r.categoryId, 'templateMappings', r._count._all);
  }
  return counts;
}

/** Whether a write failed on `(userId, groupId, nameKey)` of `Category`. */
function isCategoryNameConflict(error: unknown): boolean {
  return isUniqueConflict(
    error,
    Prisma.ModelName.Category,
    GROUP_NAME_KEY_FIELDS,
  );
}
