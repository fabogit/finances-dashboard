import { Inject, Injectable } from '@nestjs/common';
import { Category, CategoryGroup, ExpenseType, Prisma } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import { uniqueFieldsOf } from '../../common/prisma-errors.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { MissingUserContextError } from '../../prisma/user-scope.js';
import { RequestContext } from '../../request-context/request-context.js';
import {
  CategoryGroupMissingError,
  CategoryGroupNameTakenError,
  CategoryMissingError,
  CategoryNameTakenError,
} from './categories.errors.js';

/** The scoped client, or the scoped client inside an interactive `$transaction`. */
type ScopedClient =
  | PrismaService
  | Parameters<Parameters<PrismaService['$transaction']>[0]>[0];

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
 * module that talks to Prisma: it holds no rule and throws no HTTP error.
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
    if (!userId) throw new MissingUserContextError('Category', operation);
    return userId;
  }

  /** Throws CategoryGroupNameTakenError when the name key is taken (D-110). */
  async createGroup(input: NewCategoryGroup): Promise<CategoryGroup> {
    try {
      return await this.prisma.categoryGroup.create({
        data: { userId: this.userId('createGroup'), ...input },
      });
    } catch (error) {
      if (isUniqueConflict(error, 'CategoryGroup', 'userId, nameKey')) {
        throw new CategoryGroupNameTakenError();
      }
      throw error;
    }
  }

  /** The group, or null if the user has no group with this id. */
  findGroup(id: string): Promise<CategoryGroup | null> {
    return this.prisma.categoryGroup.findUnique({ where: { id } });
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

  /** Throws CategoryGroupNameTakenError when the name key is taken (D-110). */
  async updateGroup(
    id: string,
    data: { name: string; nameKey: string },
  ): Promise<CategoryGroup> {
    try {
      return await this.prisma.categoryGroup.update({ where: { id }, data });
    } catch (error) {
      if (isUniqueConflict(error, 'CategoryGroup', 'userId, nameKey')) {
        throw new CategoryGroupNameTakenError();
      }
      throw error;
    }
  }

  /** The category, or null if the user has no category with this id. */
  findCategory(id: string): Promise<Category | null> {
    return this.prisma.category.findUnique({ where: { id } });
  }

  /**
   * Changes a category; throws CategoryNameTakenError when its group, the
   * new one if it moves, already has the name key (D-75, D-110).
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
      throw error;
    }
  }

  /** The category with the side of its group, or null if the user has none with this id. */
  async findCategorySide(id: string): Promise<CategorySide | null> {
    const category = await this.prisma.category.findUnique({ where: { id } });
    if (!category) return null;
    const group = await this.prisma.categoryGroup.findUniqueOrThrow({
      where: { id: category.groupId },
    });
    return {
      id: category.id,
      groupId: category.groupId,
      name: category.name,
      isIncome: group.isIncome,
    };
  }

  /** What points to each of the categories (D-29, D-95), by category id. */
  countReferences(ids: string[]): Promise<Map<string, ReferenceCounts>> {
    return countReferences(this.prisma, ids);
  }

  /**
   * Runs `work` in one database transaction with the category to delete and
   * the target read in it; throws CategoryMissingError when the user has no
   * such category. Everything `work` writes commits together, or nothing.
   */
  async withCategoryDeletion<T>(
    categoryId: string,
    targetId: string | null,
    work: (deletion: CategoryDeletion) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      const category = await readSide(tx, categoryId);
      if (!category) throw new CategoryMissingError();
      const target =
        targetId === null ? undefined : await readSide(tx, targetId);
      return work(deletionIn(tx, [category], target));
    });
  }

  /**
   * Runs `work` in one database transaction with the group to delete, its
   * categories and the target read in it; throws CategoryGroupMissingError
   * when the user has no such group.
   */
  async withGroupDeletion<T>(
    groupId: string,
    targetId: string | null,
    work: (deletion: GroupDeletion) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      const group = await tx.categoryGroup.findUnique({
        where: { id: groupId },
      });
      if (!group) throw new CategoryGroupMissingError();
      const categories = await tx.category.findMany({
        where: { groupId: group.id },
        orderBy: { nameKey: 'asc' },
      });
      const target =
        targetId === null ? undefined : await readSide(tx, targetId);
      const sides = categories.map((c) => ({
        id: c.id,
        groupId: c.groupId,
        name: c.name,
        isIncome: group.isIncome,
      }));
      return work({
        ...deletionIn(tx, sides, target),
        group,
        deleteGroup: async () => {
          await tx.categoryGroup.delete({ where: { id: group.id } });
        },
      });
    });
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

/** A category with the side of its group, read through `client`. */
async function readSide(
  client: ScopedClient,
  id: string,
): Promise<CategorySide | null> {
  const category = await client.category.findUnique({ where: { id } });
  if (!category) return null;
  const group = await client.categoryGroup.findUniqueOrThrow({
    where: { id: category.groupId },
  });
  return {
    id: category.id,
    groupId: category.groupId,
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
  return isUniqueConflict(error, 'Category', 'userId, groupId, nameKey');
}

/**
 * Whether a write failed on the unique constraint of `model` with `fields`
 * (P2002), read as the exception filter reads it.
 */
function isUniqueConflict(
  error: unknown,
  model: Prisma.ModelName,
  fields: string,
): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002' &&
    error.meta?.modelName === model &&
    uniqueFieldsOf(error) === fields
  );
}
