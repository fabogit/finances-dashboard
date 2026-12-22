import { Prisma, PrismaClient } from '@prisma/client';
import request from 'supertest';

/**
 * How long a test waits for requests to queue on a lock before it gives up,
 * and the base of how long it may hold one: long enough for a loaded CI
 * runner, short enough that a request that never queues fails the test fast.
 */
export const LOCK_WAIT_TIMEOUT_MS = 3000;

/**
 * How long a request or a query may take to count as not waiting for a lock:
 * well under the application's lock timeout, so a wait never passes for none.
 */
export const NO_WAIT_MS = 1000;

/** Sends a request now and answers its response when it comes. */
export const send = (test: request.Test): Promise<request.Response> =>
  new Promise((resolve, reject) => {
    test.then(resolve, reject);
  });

/** The response of a request sent inside a held lock. */
export const settled = (
  pending: Promise<request.Response> | undefined,
): Promise<request.Response> =>
  pending ?? Promise.reject(new Error('The request was not sent'));

/**
 * Runs `work` inside a database transaction of the test that holds the row
 * lock of `id` in `table` (`SELECT … FOR UPDATE`), the lock a module takes
 * before a write that reads first (the account lock, D-139; the category
 * lock of #92), and releases it when `work` returns. A write of the
 * application that needs the row meanwhile waits, and `lockWaiters` sees it.
 * `holdMs` bounds the test's own transaction; raise it for a test that keeps
 * the lock past the application's lock timeout.
 */
export async function holdRowLock(
  db: PrismaClient,
  table: Prisma.ModelName,
  id: string,
  work: () => Promise<void>,
  holdMs: number = LOCK_WAIT_TIMEOUT_MS * 2,
): Promise<void> {
  // The table name comes from Prisma.ModelName, never from input.
  await db.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM ${Prisma.raw(`"${table}"`)} WHERE "id" = ${id}::uuid FOR UPDATE`;
      await work();
    },
    { timeout: holdMs },
  );
}

/**
 * How many sessions of the test database wait on a lock, as soon as
 * `expected` of them do, or after LOCK_WAIT_TIMEOUT_MS: the requests that
 * reached a lock the test holds (`pg_stat_activity`, `wait_event_type =
 * 'Lock'`).
 */
export async function lockWaiters(
  db: PrismaClient,
  expected: number,
): Promise<number> {
  const deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;
  let waiting = 0;
  while (Date.now() < deadline) {
    const [row] = await db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    waiting = row.n;
    if (waiting >= expected) return waiting;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return waiting;
}
