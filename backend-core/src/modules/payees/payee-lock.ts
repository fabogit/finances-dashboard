import { Payee, Prisma } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service.js';

/*
 * The payee lock (rules-payees.md § Concurrent writes). A write that locks
 * rows of more than one kind takes them in one order (D-159): accounts, the
 * user's list of rules, categories, payees, import templates (D-166), then the
 * transactions or the rules it changes, each kind in order of id. Categories come before payees because
 * the deletion of a category locks it and then changes the payees that have it
 * as default (D-141): a write that did the opposite would deadlock with it.
 * Raw SQL, which the scoping extension does not see: each query filters on
 * `userId`, so the row of another user is never locked nor waited for (D-130).
 */

/** The scoped client inside an interactive `$transaction`. */
export type ScopedTransaction = Parameters<
  Parameters<PrismaService['$transaction']>[0]
>[0];

/** What the lock reads of a payee: its values once the lock is held. */
export type LockedPayee = Pick<Payee, 'id' | 'defaultCategoryId'>;

/**
 * Locks categories `FOR KEY SHARE`, in order of id, so that none of them is
 * deleted before this transaction ends. A write that points to them goes on; a
 * rename or a move waits, because it changes a unique key. Answers the ids
 * found.
 */
export async function shareCategories(
  tx: ScopedTransaction,
  userId: string,
  ids: string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Category"
    WHERE "userId" = ${userId}::uuid AND "id" = ANY(${ids}::uuid[])
    ORDER BY "id"
    FOR KEY SHARE`;
  return new Set(rows.map(({ id }) => id));
}

/**
 * Locks the payee a merge or a deletion removes `FOR UPDATE`, and the target
 * of a merge `FOR NO KEY UPDATE`, in order of id, so that two crossed merges
 * queue instead of deadlocking. A merge reads what the target has, its default
 * category and its place in the rule conditions, before it writes: another
 * merge into the target, or a change of it, waits, while a new transaction on
 * the target does not. A write that points to the removed payee holds `FOR
 * KEY SHARE` on it through its foreign key until it commits: one that came
 * first is waited for, and one that comes later waits and fails on the foreign
 * key. Answers the payees found, by id.
 */
export async function lockPayees(
  tx: ScopedTransaction,
  userId: string,
  removedId: string,
  targetId: string | null,
): Promise<Map<string, LockedPayee>> {
  const ids = new Set([removedId, ...(targetId === null ? [] : [targetId])]);
  const locked = new Map<string, LockedPayee>();
  for (const id of [...ids].sort()) {
    const mode =
      id === removedId ? Prisma.sql`FOR UPDATE` : Prisma.sql`FOR NO KEY UPDATE`;
    const rows = await tx.$queryRaw<LockedPayee[]>`
      SELECT "id", "defaultCategoryId" FROM "Payee"
      WHERE "userId" = ${userId}::uuid AND "id" = ${id}::uuid
      ${mode}`;
    for (const row of rows) locked.set(row.id, row);
  }
  return locked;
}

/**
 * Locks the transactions of a payee in order of id, the order in which the
 * other writes on more than one transaction take them: an update alone would
 * take them in the order the database finds them.
 */
export async function lockTransactionsOf(
  tx: ScopedTransaction,
  userId: string,
  payeeId: string,
): Promise<void> {
  await tx.$queryRaw`
    SELECT "id" FROM "Transaction"
    WHERE "userId" = ${userId}::uuid AND "payeeId" = ${payeeId}::uuid
    ORDER BY "id"
    FOR NO KEY UPDATE`;
}
