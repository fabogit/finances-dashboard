import { PrismaClient, RuleOperator } from '@prisma/client';
import { toDbDate } from '../../src/common/calendar-date.js';
import { asUser, FIXED_USER_ID, LedgerApp } from './ledger.js';

/*
 * The transactions and the rules that the examples of the payees need,
 * written through the scoped client as the given user (the fixed user by
 * default), so that these tests need no other module.
 */

export const PAYEES = '/api/v1/payees';

/** Writes `count` regular transactions of the payee; answers their ids. */
export function writePayeeTransactions(
  ledger: LedgerApp,
  input: {
    accountId: string;
    payeeId: string | null;
    count: number;
    importedPayee?: string;
    categoryId?: string;
  },
  userId: string = FIXED_USER_ID,
): Promise<string[]> {
  return asUser(ledger, userId, async (prisma) => {
    const rows = await prisma.transaction.createManyAndReturn({
      data: Array.from({ length: input.count }, () => ({
        userId,
        accountId: input.accountId,
        kind: 'REGULAR' as const,
        date: toDbDate('2026-11-05'),
        amount: -2500,
        payeeId: input.payeeId,
        categoryId: input.categoryId ?? null,
        importedPayee: input.importedPayee ?? null,
      })),
      select: { id: true },
    });
    return rows.map((row) => row.id);
  });
}

/** What a rule of these tests has: a payee condition, and its actions. */
export interface PayeeRule {
  /** The payees the condition tests; left out for a condition on a text. */
  tests?: { operator: RuleOperator; payeeIds: string[] };
  /** The payee it sets. */
  setsPayee?: string;
  /** The notes it sets. */
  setsNotes?: string;
}

/** Writes a rule at the end of the user's order; answers its id. */
export function writePayeeRule(
  ledger: LedgerApp,
  rule: PayeeRule,
  userId: string = FIXED_USER_ID,
): Promise<string> {
  return asUser(ledger, userId, (prisma) =>
    prisma.$transaction(async (tx) => {
      const last = await tx.rule.aggregate({ _max: { position: true } });
      const { id: ruleId } = await tx.rule.create({
        data: {
          userId,
          position: (last._max.position ?? 0) + 1,
          conditionsOp: 'ALL',
        },
      });
      const condition = await tx.ruleCondition.create({
        data: rule.tests
          ? { userId, ruleId, field: 'PAYEE', operator: rule.tests.operator }
          : {
              userId,
              ruleId,
              field: 'IMPORTED_PAYEE',
              operator: 'CONTAINS',
              textValues: ['X'],
            },
      });
      await tx.ruleConditionReference.createMany({
        data: (rule.tests?.payeeIds ?? []).map((payeeId) => ({
          userId,
          conditionId: condition.id,
          payeeId,
        })),
      });
      if (rule.setsPayee) {
        await tx.ruleAction.create({
          data: {
            userId,
            ruleId,
            type: 'SET_PAYEE',
            payeeId: rule.setsPayee,
          },
        });
      }
      if (rule.setsNotes) {
        await tx.ruleAction.create({
          data: { userId, ruleId, type: 'SET_NOTES', notes: rule.setsNotes },
        });
      }
      return ruleId;
    }),
  );
}

/** What a rule tests and sets now, read with the unscoped test client. */
export async function readRule(db: PrismaClient, id: string) {
  const rule = await db.rule.findUniqueOrThrow({
    where: { id },
    include: {
      conditions: { include: { references: true } },
      actions: { orderBy: { type: 'asc' } },
    },
  });
  return {
    conditions: rule.conditions.map((c) => ({
      operator: c.operator,
      payeeIds: c.references.map((r) => r.payeeId ?? '').toSorted(),
    })),
    actions: rule.actions.map((a) => ({
      type: a.type,
      payeeId: a.payeeId,
      notes: a.notes,
    })),
  };
}
