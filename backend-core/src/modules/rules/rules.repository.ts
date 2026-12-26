import { Inject, Injectable } from '@nestjs/common';
import { Prisma, RuleConditionField, RuleConditionsOp } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import {
  isRowLockBusy,
  ROW_LOCK_TRANSACTION_OPTIONS,
  setLockTimeout,
} from '../../common/row-lock.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { MissingUserContextError } from '../../prisma/user-scope.js';
import { RequestContext } from '../../request-context/request-context.js';
import { ScopedTransaction, shareCategories } from '../payees/payee-lock.js';
import type {
  ActionDefinition,
  ConditionDefinition,
} from './engine/rule-definition.js';
import { lockRuleList, shareAccounts, sharePayees } from './rule-lock.js';
import {
  RULE_PARTS,
  RuleRow,
  toActionColumns,
  toConditionColumns,
} from './rule.mapper.js';
import { RulesBusyError } from './rules.errors.js';

/** The kinds of row that a rule points to. */
export const ReferenceKind = {
  ACCOUNTS: 'accounts',
  CATEGORIES: 'categories',
  PAYEES: 'payees',
} as const;

export type ReferenceKind = (typeof ReferenceKind)[keyof typeof ReferenceKind];

/** Something for each kind of row that a rule points to: its ids, by default. */
export type RuleReferences<T = string[]> = Record<ReferenceKind, T>;

/** What a write changes of a rule; a list left out stays as it is. */
export interface RuleChange {
  conditionsOp?: RuleConditionsOp;
  conditions?: ConditionDefinition[];
  actions?: ActionDefinition[];
}

/** The rules of the user inside the database transaction that holds their list. */
export interface LockedRules {
  /** The ids that exist among those the write named, by kind. */
  found: RuleReferences<ReadonlySet<string>>;
  find(id: string): Promise<RuleRow | null>;
  /** Adds a rule after the last one. */
  create(rule: Required<RuleChange>): Promise<RuleRow>;
  update(id: string, change: RuleChange): Promise<RuleRow>;
  /** Deletes a rule with its conditions and actions; the others keep their place. */
  delete(id: string): Promise<void>;
  /**
   * Puts a rule just before another, or after the last one when `before` is
   * null, and moves by one the rules in between. The unique position is checked
   * row by row, so all of them first go to a free range below zero.
   */
  move(rule: RulePlace, before: RulePlace | null): Promise<void>;
}

/** A rule and its place in the order. */
export type RulePlace = Pick<RuleRow, 'id' | 'position'>;

/** No row named. */
export const NO_REFERENCES: RuleReferences = {
  accounts: [],
  categories: [],
  payees: [],
};

/**
 * Rules in the database: it checks no request and throws no HTTP error. Every
 * model query goes through the scoped client (D-48); the raw SQL is in
 * rule-lock.ts and payee-lock.ts, each query with its isolation test (D-130).
 */
@Injectable()
export class RulesRepository {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly cls: ClsService<RequestContext>,
  ) {}

  /** The rules in the user's order: all of them, or those among `ids`. */
  findAll(ids?: string[]): Promise<RuleRow[]> {
    return this.prisma.rule.findMany({
      where: ids && { id: { in: ids } },
      include: RULE_PARTS,
      orderBy: { position: 'asc' },
    });
  }

  /** The rule, or null if the user has no rule with this id. */
  find(id: string): Promise<RuleRow | null> {
    return this.prisma.rule.findUnique({ where: { id }, include: RULE_PARTS });
  }

  /**
   * Runs `work` in one database transaction that holds the user's list of
   * rules, so that writes of rules queue, and keeps the rows that the rule
   * names: the accounts first, then the list, the categories and the payees
   * (D-159). Throws RulesBusyError when a wait runs out or the database breaks
   * a deadlock.
   */
  async withList<T>(
    named: RuleReferences,
    work: (rules: LockedRules) => Promise<T>,
  ): Promise<T> {
    const userId = this.cls.get('userId');
    if (!userId)
      throw new MissingUserContextError(Prisma.ModelName.Rule, 'withList');
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw(setLockTimeout());
        const accounts = await shareAccounts(tx, userId, named.accounts);
        await lockRuleList(tx, userId);
        const categories = await shareCategories(tx, userId, named.categories);
        const payees = await sharePayees(tx, userId, named.payees);
        return work(lockedRules(tx, userId, { accounts, categories, payees }));
      }, ROW_LOCK_TRANSACTION_OPTIONS);
    } catch (error) {
      if (isRowLockBusy(error)) throw new RulesBusyError();
      throw error;
    }
  }
}

function lockedRules(
  tx: ScopedTransaction,
  userId: string,
  found: RuleReferences<ReadonlySet<string>>,
): LockedRules {
  const read = (id: string) =>
    tx.rule.findUniqueOrThrow({ where: { id }, include: RULE_PARTS });
  const lastPosition = async () =>
    (await tx.rule.aggregate({ _max: { position: true } }))._max.position ?? 0;
  return {
    found,
    find: (id) => tx.rule.findUnique({ where: { id }, include: RULE_PARTS }),
    create: async ({ conditionsOp, conditions, actions }) => {
      const { id } = await tx.rule.create({
        data: { userId, conditionsOp, position: (await lastPosition()) + 1 },
      });
      await writeConditions(tx, userId, id, conditions);
      await writeActions(tx, userId, id, actions);
      return read(id);
    },
    update: async (id, { conditionsOp, conditions, actions }) => {
      // Changes `updatedAt` even when only a list is replaced.
      await tx.rule.update({ where: { id }, data: { conditionsOp } });
      if (conditions) {
        // Their references go with them (ON DELETE CASCADE).
        await tx.ruleCondition.deleteMany({ where: { ruleId: id } });
        await writeConditions(tx, userId, id, conditions);
      }
      if (actions) {
        await tx.ruleAction.deleteMany({ where: { ruleId: id } });
        await writeActions(tx, userId, id, actions);
      }
      return read(id);
    },
    delete: async (id) => {
      await tx.rule.delete({ where: { id } });
    },
    move: async (rule, before) => {
      const last = await lastPosition();
      // Up: it takes the place of `before`, and what was in between goes down
      // by one. Down: it takes the place before `before`, and they go up.
      const isMovingUp = before !== null && before.position < rule.position;
      const target = isMovingUp
        ? before.position
        : before === null
          ? last
          : before.position - 1;
      const between = {
        gte: Math.min(rule.position, target),
        lte: Math.max(rule.position, target),
      };
      const offset = last + 1;
      await tx.rule.updateMany({
        where: { position: between },
        data: { position: { decrement: offset } },
      });
      await tx.rule.updateMany({
        where: { position: { lt: 0 }, id: { not: rule.id } },
        data: { position: { increment: offset + (isMovingUp ? 1 : -1) } },
      });
      await tx.rule.update({
        where: { id: rule.id },
        data: { position: target },
      });
    },
  };
}

async function writeConditions(
  tx: ScopedTransaction,
  userId: string,
  ruleId: string,
  conditions: ConditionDefinition[],
): Promise<void> {
  const written = await tx.ruleCondition.createManyAndReturn({
    data: conditions.map((condition, position) => ({
      userId,
      ruleId,
      position,
      ...toConditionColumns(condition),
    })),
    select: { id: true, position: true },
  });
  await tx.ruleConditionReference.createMany({
    data: written.flatMap(({ id: conditionId, position }) =>
      referencesIn(conditions[position]).map((reference) => ({
        userId,
        conditionId,
        ...reference,
      })),
    ),
  });
}

/** The payees or the accounts of a condition, one row each; none for the others. */
function referencesIn(
  condition: ConditionDefinition,
): { payeeId?: string; accountId?: string }[] {
  switch (condition.field) {
    case RuleConditionField.PAYEE:
      return condition.payeeIds.map((payeeId) => ({ payeeId }));
    case RuleConditionField.ACCOUNT:
      return condition.accountIds.map((accountId) => ({ accountId }));
    case RuleConditionField.DESCRIPTION:
    case RuleConditionField.IMPORTED_PAYEE:
    case RuleConditionField.BANK_CATEGORY:
    case RuleConditionField.AMOUNT:
    case RuleConditionField.AMOUNT_IN:
    case RuleConditionField.AMOUNT_OUT:
    case RuleConditionField.DATE:
      return [];
  }
}

async function writeActions(
  tx: ScopedTransaction,
  userId: string,
  ruleId: string,
  actions: ActionDefinition[],
): Promise<void> {
  await tx.ruleAction.createMany({
    data: actions.map((action) => ({
      userId,
      ruleId,
      ...toActionColumns(action),
    })),
  });
}
