import { Prisma } from '@prisma/client';
import { PrismaErrorCode, sqlStateOf } from './prisma-errors.js';

/*
 * The row lock of a write that reads before it writes: the account lock
 * (D-139), and the category lock of #92. A write takes it with `SELECT … FOR
 * UPDATE` inside an interactive transaction; a second write on the same rows
 * waits, but not without end: past ROW_LOCK_TIMEOUT_MS the database gives up
 * the wait, and the route answers 503 with `Retry-After` (D-140). The same
 * answer when the database aborts the transaction to break a deadlock with
 * another write: nothing was written, and the same request can be sent again.
 */

/**
 * How long a write waits for a row lock before it gives up (`lock_timeout`).
 * A write holds the lock for a handful of queries, milliseconds, so a wait of
 * three seconds means the holder is stuck or unusually slow: the request then
 * gives its connection back and answers 503, instead of queueing until the
 * client gives up while holding a connection of the pool. Three seconds is
 * also well inside ROW_LOCK_TRANSACTION_OPTIONS.timeout, so the wait, not the
 * transaction, is what runs out first.
 */
export const ROW_LOCK_TIMEOUT_MS = 3000;

/**
 * The options of the interactive transaction that takes a row lock, explicit
 * rather than Prisma's defaults so that they stay consistent with
 * ROW_LOCK_TIMEOUT_MS. `maxWait`, two seconds (Prisma's default): how long to
 * wait for a connection to start the transaction. `timeout`, ten seconds:
 * how long the transaction may run, the lock wait plus the queries of the
 * write with ample room; Prisma's default of five would leave two seconds
 * after a full lock wait. Past either, Prisma throws P2028, answered 503 like
 * a lock timeout.
 */
export const ROW_LOCK_TRANSACTION_OPTIONS = {
  maxWait: 2000,
  timeout: 10_000,
} as const;

/**
 * The `Retry-After` of a 503 for a busy resource, in seconds: the lock it
 * waited for is normally held for milliseconds, so a client that waits one
 * second meets it free, unless the holder is stuck.
 */
export const BUSY_RETRY_AFTER_SECONDS = 1;

/**
 * Sets `lock_timeout` to ROW_LOCK_TIMEOUT_MS for the current transaction
 * only: `SET LOCAL`, written as `set_config(…, true)` so that the value is a
 * parameter. Run it in the transaction before the `FOR UPDATE`.
 */
export function setLockTimeout(): Prisma.Sql {
  return Prisma.sql`SELECT set_config('lock_timeout', ${`${ROW_LOCK_TIMEOUT_MS}ms`}, true)`;
}

/** SQLSTATE 55P03, lock_not_available: `lock_timeout` ran out. */
const LOCK_NOT_AVAILABLE = '55P03';

/** SQLSTATE 40P01, deadlock_detected: the database broke a cycle of waits. */
const DEADLOCK_DETECTED = '40P01';

/**
 * Whether a write failed because the rows it needed were busy: the wait for
 * the lock ran out (55P03, reported by Prisma as P2010 from the raw query),
 * the transaction could not start or ran past its timeout (P2028), or the
 * database aborted it to break a deadlock with another write (40P01, from a
 * raw or a model query, or P2034, Prisma's code for a write conflict or a
 * deadlock). In each case the transaction was rolled back, so sending the
 * same request again is safe.
 */
export function isRowLockBusy(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (
    error.code === PrismaErrorCode.TRANSACTION_API ||
    error.code === PrismaErrorCode.TRANSACTION_CONFLICT
  ) {
    return true;
  }
  const sqlState = sqlStateOf(error);
  return sqlState === LOCK_NOT_AVAILABLE || sqlState === DEADLOCK_DETECTED;
}
