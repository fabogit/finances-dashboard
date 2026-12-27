import { Transaction } from '@prisma/client';
import type { ScopedTransaction } from '../payees/payee-lock.js';

/*
 * The locks of the rules (rules-payees.md § Concurrent writes), in the order
 * of the whole core (D-159): accounts, the user's list of rules, categories,
 * payees, import templates (D-166), then the transactions or the rules, each
 * kind in order of id. Raw SQL, which the scoping extension does not see: each query filters on the
 * user itself, so the row of another user is never locked nor waited for
 * (D-130).
 */

/**
 * Locks the user's list of rules, until the transaction ends. Every write of
 * the rules takes it, so that two of them never give the same position, and
 * so does a merge or a deletion of a payee, which changes rules too. The lock
 * is on the row of the user, since an empty list has no row of its own; `FOR
 * NO KEY UPDATE` lets through the writes that only point to the user.
 */
export async function lockRuleList(
  tx: ScopedTransaction,
  userId: string,
): Promise<void> {
  await tx.$queryRaw`
    SELECT "id" FROM "User" WHERE "id" = ${userId}::uuid
    FOR NO KEY UPDATE`;
}

/**
 * Locks accounts `FOR KEY SHARE`, in order of id, so that none is deleted
 * before this transaction ends; answers the ids found.
 */
export async function shareAccounts(
  tx: ScopedTransaction,
  userId: string,
  ids: string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Account"
    WHERE "userId" = ${userId}::uuid AND "id" = ANY(${ids}::uuid[])
    ORDER BY "id"
    FOR KEY SHARE`;
  return new Set(rows.map(({ id }) => id));
}

/** As shareAccounts, for payees: a merge or a deletion of one of them waits. */
export async function sharePayees(
  tx: ScopedTransaction,
  userId: string,
  ids: string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Payee"
    WHERE "userId" = ${userId}::uuid AND "id" = ANY(${ids}::uuid[])
    ORDER BY "id"
    FOR KEY SHARE`;
  return new Set(rows.map(({ id }) => id));
}

/** What a lock on transactions reads: enough to see whether one changed. */
export type LockedTransactionRow = Pick<Transaction, 'id' | 'updatedAt'>;

/** Locks transactions in order of id; answers those found, as they are now. */
export async function lockTransactions(
  tx: ScopedTransaction,
  userId: string,
  ids: string[],
): Promise<LockedTransactionRow[]> {
  return tx.$queryRaw<LockedTransactionRow[]>`
    SELECT "id", "updatedAt" FROM "Transaction"
    WHERE "userId" = ${userId}::uuid AND "id" = ANY(${ids}::uuid[])
    ORDER BY "id"
    FOR NO KEY UPDATE`;
}
