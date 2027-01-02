import { Prisma } from '@prisma/client';
import { adapterErrorKindOf, sqlStateOf } from '../prisma-errors.js';

/*
 * What the exception filter writes in the log about an unexpected error. An
 * error can hold the user's data in its message (Prisma puts there the values
 * of a query it refuses), and its stack begins with the message: nothing here
 * returns the message (D-171).
 */

/** The start of a stack: the type of the error, and a code of Node if any. */
const STACK_TYPE = /^[\w$.]+(?: \[\w+\])?/;

/** A line of a stack that is a call. */
const STACK_CALL = /^ {4}at \S/;

/**
 * The type of an exception, with the code of Prisma and the SQLSTATE of
 * PostgreSQL when it has them. With no SQLSTATE, the reason of the driver
 * adapter: a raw query fails with the same P2010 whatever the cause, a database
 * that is down included.
 */
export function describeException(exception: unknown): string {
  if (!(exception instanceof Error)) {
    return `(not an Error: ${typeof exception})`;
  }
  if (!(exception instanceof Prisma.PrismaClientKnownRequestError)) {
    return exception.name;
  }
  const cause = sqlStateOf(exception) ?? adapterErrorKindOf(exception);
  return [exception.name, exception.code, cause].filter(Boolean).join(' ');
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
