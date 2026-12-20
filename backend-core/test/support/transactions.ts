import { AccountType } from '@prisma/client';
import request from 'supertest';
import { toNameKey } from '../../src/common/name-key.js';
import { asUser, FIXED_USER_ID, LedgerApp } from './ledger.js';

/*
 * The data the examples of the transactions and transfers flows need. Accounts
 * through the API of #91, categories through the API of #92; payees, which
 * only #79 will create through the API, at the data level through the scoped
 * client, as the acceptance criteria of #74 ask.
 */

export const ACCOUNTS = '/api/v1/accounts';
export const TRANSACTIONS = '/api/v1/transactions';
export const TRANSFERS = '/api/v1/transfers';

/** An id no row has. */
export const MISSING_ID = '00000000-0000-4000-8000-000000000000';

/** A transaction as the API answers it. */
export interface TransactionBody {
  id: string;
  accountId: string;
  kind: string;
  date: string;
  time: string | null;
  amount: number;
  categoryId: string | null;
  payeeId: string | null;
  notes: string | null;
  transferId: string | null;
  transferAccountId: string | null;
  description: string | null;
  importedPayee: string | null;
  createdAt: string;
  updatedAt: string;
}

/** The two sides of a transfer: `from` has the negative amount. */
export interface TransferBody {
  from: TransactionBody;
  to: TransactionBody;
}

/** An error as the global exception filter answers it. */
export interface ErrorBody {
  error: string;
  message: string;
}

/** Opens an account through the API (#91) and answers its id. */
export async function openAccount(
  ledger: LedgerApp,
  input: {
    name: string;
    isOnBudget?: boolean;
    type?: AccountType;
    amount?: number;
    date?: string;
  },
): Promise<string> {
  const res = await request(ledger.server)
    .post(ACCOUNTS)
    .send({
      name: input.name,
      type: input.type ?? 'CHECKING',
      isOnBudget: input.isOnBudget ?? true,
      startingBalance: {
        amount: input.amount ?? 0,
        date: input.date ?? '2026-01-01',
      },
    })
    .expect(201);
  return (res.body as { id: string }).id;
}

/**
 * Creates the category "group › name" through the API (#92), with its group
 * when the user has none of that name, and answers the ids of both.
 */
export async function createCategory(
  ledger: LedgerApp,
  groupName: string,
  name: string,
  isIncome = false,
): Promise<{ groupId: string; categoryId: string }> {
  const groups = await request(ledger.server)
    .get('/api/v1/category-groups')
    .expect(200);
  let groupId = (groups.body as { id: string; name: string }[]).find(
    (group) => group.name === groupName,
  )?.id;
  if (!groupId) {
    const created = await request(ledger.server)
      .post('/api/v1/category-groups')
      .send({ name: groupName, isIncome })
      .expect(201);
    groupId = (created.body as { id: string }).id;
  }
  const category = await request(ledger.server)
    .post('/api/v1/categories')
    .send({ groupId, name })
    .expect(201);
  return { groupId, categoryId: (category.body as { id: string }).id };
}

/** Writes a payee at the data level, as the user (payee CRUD is #79); answers its id. */
export function writePayee(
  ledger: LedgerApp,
  name: string,
  userId: string = FIXED_USER_ID,
): Promise<string> {
  return asUser(ledger, userId, async (prisma) => {
    const payee = await prisma.payee.create({
      data: { userId, name, nameKey: toNameKey(name) },
    });
    return payee.id;
  });
}

/** The balance of an account at a date, through the API of #91. */
export async function balanceAt(
  ledger: LedgerApp,
  accountId: string,
  date: string,
): Promise<number> {
  const res = await request(ledger.server)
    .get(`${ACCOUNTS}/${accountId}/balance`)
    .query({ date })
    .expect(200);
  return (res.body as { balance: number }).balance;
}

/** The sum of the current balances of every account of the user: the Net Worth. */
export async function netWorth(ledger: LedgerApp): Promise<number> {
  const res = await request(ledger.server).get(ACCOUNTS).expect(200);
  return (res.body as { balance: number }[]).reduce(
    (sum, account) => sum + account.balance,
    0,
  );
}
