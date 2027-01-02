import { Prisma } from '@prisma/client';
import { databaseNamesOf, sqlStateOf } from '../prisma-errors.js';

/*
 * What the exception filter writes in the log about an error. An error can hold
 * the user's data in its message (Prisma puts there the values of a query it
 * refuses), and its stack begins with the message: nothing here returns the
 * message (D-171).
 */

/** The start of a stack: the type of the error, and a code of Node if any. */
const STACK_TYPE = /^[\w$.]+(?: \[\w+\])?/;

/** A line of a stack that is a call. */
const STACK_CALL = /^ {4}at \S/;

/** Whether an exception is an error of Prisma with a code. */
export function isDatabaseError(
  exception: unknown,
): exception is Prisma.PrismaClientKnownRequestError {
  return exception instanceof Prisma.PrismaClientKnownRequestError;
}

/**
 * The type of an exception. For an error of the database also the code of
 * Prisma, the SQLSTATE, the reason, and the table, the column and the
 * constraint when they are known.
 */
export function describeException(exception: unknown): string {
  if (!(exception instanceof Error)) {
    return `(not an Error: ${typeof exception})`;
  }
  if (!isDatabaseError(exception)) return exception.name;

  const { reason, ...names } = databaseNamesOf(exception);
  return [
    exception.name,
    exception.code,
    sqlStateOf(exception),
    reason,
    ...Object.entries(names).map(([label, name]) => name && `${label}=${name}`),
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * The calls in the stack of an exception, without the message that precedes
 * them. The message is taken off the start, not recognised by its lines: one
 * with a line break can imitate a call. Undefined when the stack does not
 * begin with the message, as when it was changed afterwards: where it ends is
 * not known then. One cut short exactly at a line break is not noticed; no code
 * of ours changes the message of an error.
 */
export function stackCallsOf(exception: unknown): string | undefined {
  if (!(exception instanceof Error)) return undefined;
  // Both can be assigned, so the types of Error do not hold
  const { message, stack }: { message: unknown; stack?: unknown } = exception;
  if (typeof message !== 'string' || typeof stack !== 'string') {
    return undefined;
  }

  const type = STACK_TYPE.exec(stack)?.[0];
  if (type === undefined) return undefined;
  // With no message Node writes the type alone; Vitest leaves the colon
  const start = [
    `${type}: ${message}\n`,
    ...(message ? [] : [`${type}\n`]),
  ].find((text) => stack.startsWith(text));
  if (start === undefined) return undefined;

  const lines = stack.slice(start.length).split('\n');
  const end = lines.findIndex((line) => !STACK_CALL.test(line));
  return lines.slice(0, end === -1 ? undefined : end).join('\n') || undefined;
}
