import { TransactionKind } from '@prisma/client';
import request from 'supertest';
import { toDbDate } from '../../src/common/calendar-date.js';
import { asUser, FIXED_USER_ID, LedgerApp } from './ledger.js';

export const RULES = '/api/v1/rules';
export const APPLICATION = `${RULES}/application`;

/** A condition or an action, as the API takes and answers it. */
export type RulePart = Record<string, unknown>;

/** A rule as the API answers it. */
export interface RuleBody {
  id: string;
  position: number;
  conditionsOp: 'ALL' | 'ANY';
  conditions: RulePart[];
  actions: RulePart[];
  createdAt: string;
  updatedAt: string;
}

/** What a rule changes of a field of a transaction. */
export interface FieldChange {
  from: string | null;
  to: string;
  ruleId: string;
}

/** A page of the preview on existing transactions. */
export interface ApplicationPreviewBody {
  changes: {
    transactionId: string;
    version: string;
    accountId: string;
    date: string;
    amount: number;
    description: string | null;
    importedPayee: string | null;
    payeeId: FieldChange | null;
    categoryId: FieldChange | null;
    notes: FieldChange | null;
  }[];
  evaluated: number;
  nextCursor: string | null;
}

/** A condition on a text of the bank with one value, "contains" by default. */
export const onText = (
  field: 'DESCRIPTION' | 'IMPORTED_PAYEE' | 'BANK_CATEGORY',
  value: string,
  operator = 'CONTAINS',
): RulePart => ({ field, operator, values: [value] });

/** The condition "payee is", or another operator with one payee or more. */
export const onPayee = (
  payeeIds: string | string[],
  operator = 'IS',
): RulePart => ({
  field: 'PAYEE',
  operator,
  payeeIds: [payeeIds].flat(),
});

export const setPayee = (payeeId: string): RulePart => ({
  type: 'SET_PAYEE',
  payeeId,
});

export const setCategory = (categoryId: string): RulePart => ({
  type: 'SET_CATEGORY',
  categoryId,
});

export const setNotes = (notes: string): RulePart => ({
  type: 'SET_NOTES',
  notes,
});

export const transferTo = (accountId: string): RulePart => ({
  type: 'TRANSFER_TO',
  accountId,
});

/** Creates a rule through the API; every condition must hold unless `op` says so. */
export async function createRule(
  ledger: LedgerApp,
  conditions: RulePart[],
  actions: RulePart[],
  conditionsOp: 'ALL' | 'ANY' = 'ALL',
): Promise<RuleBody> {
  const res = await request(ledger.server)
    .post(RULES)
    .send({ conditionsOp, conditions, actions });
  if (res.status !== 201) {
    throw new Error(`POST /rules: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body as RuleBody;
}

/** The rules of the fixed user, in their order. */
export async function listRules(ledger: LedgerApp): Promise<RuleBody[]> {
  const res = await request(ledger.server).get(RULES).expect(200);
  return res.body as RuleBody[];
}

/** A transaction with the texts of the bank, which no route writes by hand. */
export interface BankRow {
  accountId: string;
  date?: string;
  amount?: number;
  kind?: TransactionKind;
  description?: string;
  importedPayee?: string;
  bankCategory?: string;
  payeeId?: string;
  categoryId?: string;
  notes?: string;
}

/** Writes transactions through the scoped client; answers their ids, in order. */
export function writeBankRows(
  ledger: LedgerApp,
  rows: BankRow[],
  userId: string = FIXED_USER_ID,
): Promise<string[]> {
  return asUser(ledger, userId, async (prisma) => {
    const written = await prisma.transaction.createManyAndReturn({
      data: rows.map(({ date = '2026-11-05', ...row }) => ({
        userId,
        kind: 'REGULAR' as const,
        amount: -2500,
        ...row,
        date: toDbDate(date),
      })),
      select: { id: true },
    });
    return written.map(({ id }) => id);
  });
}
