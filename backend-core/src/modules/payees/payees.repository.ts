import { Inject, Injectable } from '@nestjs/common';
import { Payee, Prisma, RuleActionType } from '@prisma/client';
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
import { lockRuleList } from '../rules/rule-lock.js';
import {
  LockedPayee,
  lockPayees,
  lockTransactionsOf,
  ScopedTransaction,
  shareCategories,
} from './payee-lock.js';
import {
  PayeeBusyError,
  PayeeMissingError,
  PayeeNameTakenError,
} from './payees.errors.js';

/** The scoped client, or the scoped client inside an interactive `$transaction`. */
type ScopedClient = PrismaService | ScopedTransaction;

/** What points to a payee, as a merge or a deletion changes it (D-91). */
export interface PayeeReferences {
  transactions: number;
  /** The distinct rules that test the payee, set it, or both. */
  rules: number;
  ruleConditions: number;
  ruleActions: number;
}

/** What the deletion of a payee leaves behind in the rules (D-91). */
export interface PayeeLeftovers {
  /** Rules whose only action sets the payee. */
  rulesWithoutActions: number;
  /** Conditions that test this payee only. */
  conditionsWithoutPayee: number;
}

/** A merge or a deletion inside its database transaction, its locks taken. */
export interface PayeeRemoval {
  payee: LockedPayee;
  /** The target of a merge; null when missing, or when none was asked. */
  target: LockedPayee | null;
  countReferences(): Promise<PayeeReferences>;
  countLeftovers(): Promise<PayeeLeftovers>;
  /** Moves what points to the payee to the target, then deletes the payee. */
  mergeInto(target: LockedPayee): Promise<void>;
  /**
   * Leaves the transactions without a payee, removes the rule actions and the
   * condition values that name it, then deletes the payee.
   */
  delete(): Promise<void>;
}

/** What creating a payee writes. */
export interface NewPayee {
  name: string;
  nameKey: string;
  defaultCategoryId: string | null;
}

/**
 * Payees in the database, the only class of the module that talks to Prisma:
 * it checks no request and throws no HTTP error. Every model query goes
 * through the scoped client (D-48); raw SQL, which the extension does not
 * see, reads the user from the context and filters on it here, and each raw
 * query has its own isolation test (D-130).
 */
@Injectable()
export class PayeesRepository {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly cls: ClsService<RequestContext>,
  ) {}

  /** The user of the request context (D-128). */
  private userId(operation: string): string {
    const userId = this.cls.get('userId');
    if (!userId)
      throw new MissingUserContextError(Prisma.ModelName.Payee, operation);
    return userId;
  }

  /** Every payee of the user, by name ignoring case. */
  findAll(): Promise<Payee[]> {
    return this.prisma.payee.findMany({ orderBy: { nameKey: 'asc' } });
  }

  /** The payee, or null if the user has no payee with this id. */
  find(id: string): Promise<Payee | null> {
    return this.prisma.payee.findUnique({ where: { id } });
  }

  /** Whether the user has a category with this id. */
  async hasCategory(id: string): Promise<boolean> {
    return (await this.prisma.category.count({ where: { id } })) > 0;
  }

  /**
   * Throws PayeeNameTakenError when the name key is taken (D-110), and
   * PayeeBusyError as `update` does.
   */
  create(input: NewPayee): Promise<Payee> {
    const userId = this.userId('create');
    return this.writing((tx) =>
      tx.payee.create({ data: { userId, ...input } }),
    );
  }

  /**
   * Throws PayeeNameTakenError when the name key is taken (D-110),
   * PayeeMissingError when another write deleted the payee meanwhile, and
   * PayeeBusyError when it waited too long or the database aborted it. The
   * update takes the row of the payee, then its new default category through
   * the foreign key; the deletion of a group that holds the old default and
   * the new one takes them in the opposite order.
   */
  update(id: string, data: Partial<NewPayee>): Promise<Payee> {
    return this.writing((tx) => tx.payee.update({ where: { id }, data }));
  }

  countReferences(id: string): Promise<PayeeReferences> {
    return countReferences(this.prisma, id);
  }

  countLeftovers(id: string): Promise<PayeeLeftovers> {
    return countLeftovers(this.prisma, id);
  }

  /**
   * Runs `work` in one database transaction that holds the locks of a merge
   * into `targetId`, or of a deletion when it is null: the user's list of
   * rules, the categories of the payee and of its transactions, the payees,
   * then its transactions (payee-lock.ts). The categories are read again under
   * the lock of the payee: when a write that was first brought a new one,
   * everything starts over, once. Throws PayeeMissingError when the user has
   * no such payee, and PayeeBusyError when a wait runs out, the database
   * breaks a deadlock, or the categories changed twice.
   */
  async withRemoval<T>(
    id: string,
    targetId: string | null,
    work: (removal: PayeeRemoval) => Promise<T>,
  ): Promise<T> {
    const userId = this.userId('withRemoval');
    for (let attempt = 0; attempt < 2; attempt++) {
      const done = await this.writing(async (tx) => {
        await lockRuleList(tx, userId);
        const categories = await categoriesOf(tx, id);
        await shareCategories(tx, userId, [...categories]);
        const locked = await lockPayees(tx, userId, id, targetId);
        const payee = locked.get(id);
        if (!payee) throw new PayeeMissingError();
        const now = await categoriesOf(tx, id);
        if ([...now].some((c) => !categories.has(c))) return null;
        await lockTransactionsOf(tx, userId, id);
        const target =
          targetId === null ? null : (locked.get(targetId) ?? null);
        return { value: await work(removalIn(tx, payee, target)) };
      });
      if (done) return done.value;
    }
    throw new PayeeBusyError();
  }

  /**
   * Runs `work` in an interactive transaction whose lock waits are bounded by
   * ROW_LOCK_TIMEOUT_MS, and turns what the database refuses into the errors
   * of the module.
   */
  private async writing<T>(
    work: (tx: ScopedTransaction) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw(setLockTimeout());
        return work(tx);
      }, ROW_LOCK_TRANSACTION_OPTIONS);
    } catch (error) {
      if (
        isUniqueConflict(error, Prisma.ModelName.Payee, USER_NAME_KEY_FIELDS)
      ) {
        throw new PayeeNameTakenError();
      }
      if (isRecordMissing(error)) throw new PayeeMissingError();
      if (isRowLockBusy(error)) throw new PayeeBusyError();
      throw error;
    }
  }
}

/** The categories that a merge or a deletion of the payee must keep in place. */
async function categoriesOf(
  tx: ScopedTransaction,
  payeeId: string,
): Promise<Set<string>> {
  const payee = await tx.payee.findUnique({
    where: { id: payeeId },
    select: { defaultCategoryId: true },
  });
  const ofTransactions = await tx.transaction.groupBy({
    by: ['categoryId'],
    where: { payeeId },
  });
  const ids = [
    payee?.defaultCategoryId,
    ...ofTransactions.map((row) => row.categoryId),
  ];
  return new Set(ids.filter((id) => typeof id === 'string'));
}

function removalIn(
  tx: ScopedTransaction,
  payee: LockedPayee,
  target: LockedPayee | null,
): PayeeRemoval {
  const ofPayee = { payeeId: payee.id };
  return {
    payee,
    target,
    countReferences: () => countReferences(tx, payee.id),
    countLeftovers: () => countLeftovers(tx, payee.id),
    mergeInto: async ({ id: payeeId }) => {
      await tx.transaction.updateMany({ where: ofPayee, data: { payeeId } });
      // A condition holds a payee once: where the target already is, the
      // value of the merged payee goes, instead of becoming a second one.
      const withTarget = await tx.ruleConditionReference.findMany({
        where: { payeeId },
        select: { conditionId: true },
      });
      await tx.ruleConditionReference.deleteMany({
        where: {
          ...ofPayee,
          conditionId: { in: withTarget.map((row) => row.conditionId) },
        },
      });
      await tx.ruleConditionReference.updateMany({
        where: ofPayee,
        data: { payeeId },
      });
      await tx.ruleAction.updateMany({ where: ofPayee, data: { payeeId } });
      if (payee.defaultCategoryId !== null) {
        await tx.payee.updateMany({
          where: { id: payeeId, defaultCategoryId: null },
          data: { defaultCategoryId: payee.defaultCategoryId },
        });
      }
      await tx.payee.delete({ where: { id: payee.id } });
    },
    delete: async () => {
      await tx.transaction.updateMany({
        where: ofPayee,
        data: { payeeId: null },
      });
      await tx.ruleAction.deleteMany({ where: ofPayee });
      await tx.ruleConditionReference.deleteMany({ where: ofPayee });
      await tx.payee.delete({ where: { id: payee.id } });
    },
  };
}

async function countReferences(
  client: ScopedClient,
  payeeId: string,
): Promise<PayeeReferences> {
  const transactions = await client.transaction.count({ where: { payeeId } });
  const conditions = await client.ruleCondition.findMany({
    where: { references: { some: { payeeId } } },
    select: { ruleId: true },
  });
  const actions = await client.ruleAction.findMany({
    where: { payeeId },
    select: { ruleId: true },
  });
  return {
    transactions,
    rules: new Set([...conditions, ...actions].map((row) => row.ruleId)).size,
    ruleConditions: conditions.length,
    ruleActions: actions.length,
  };
}

async function countLeftovers(
  client: ScopedClient,
  payeeId: string,
): Promise<PayeeLeftovers> {
  return {
    rulesWithoutActions: await client.rule.count({
      where: {
        actions: {
          some: { payeeId },
          none: { type: { not: RuleActionType.SET_PAYEE } },
        },
      },
    }),
    conditionsWithoutPayee: await client.ruleCondition.count({
      where: {
        references: {
          some: { payeeId },
          none: { payeeId: { not: payeeId } },
        },
      },
    }),
  };
}
