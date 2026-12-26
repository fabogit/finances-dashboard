import { z } from 'zod';

/**
 * The smallest amount a money column holds: a PostgreSQL `integer` (Prisma
 * `Int`, 32 bits) in cents, −21,474,836.48 € (D-59, ADR-0009).
 */
export const MIN_CENTS = -2_147_483_648;

/**
 * The largest amount a money column holds: a PostgreSQL `integer` (Prisma
 * `Int`, 32 bits) in cents, 21,474,836.47 € (D-59, ADR-0009).
 */
export const MAX_CENTS = 2_147_483_647;

/**
 * An amount that is stored: an integer number of cents within the bounds of
 * `Int`, never a decimal and never a string (D-59, ADR-0010). One cent past a
 * bound is a `400` that names the field, not a database error.
 */
export const centsSchema = z
  .int()
  .min(MIN_CENTS)
  .max(MAX_CENTS)
  .meta({ description: 'Cents, signed: 1234 is 12.34 €' });

/**
 * A sum of amounts, such as a balance: an integer number of cents that can
 * pass the bounds of `Int` (a `SUM` over integers is a `bigint`), within the
 * safe integers of JavaScript, which `z.int()` keeps to.
 */
export const balanceSchema = z
  .int()
  .meta({ description: 'Cents, signed; a sum, not bound to the range of Int' });

/** Whether a computed amount, such as a difference, fits in a money column. */
export function isValidCents(amount: number): boolean {
  return Number.isInteger(amount) && amount >= MIN_CENTS && amount <= MAX_CENTS;
}

/**
 * The value of a `SUM` of amounts as a number of cents. PostgreSQL sums
 * integers to a `bigint`, which raw SQL returns as a `BigInt`, and to `NULL`
 * over no rows. Throws rather than lose cents past the safe integers, which
 * no real balance reaches.
 */
export function sumToCents(sum: bigint | number | null): number {
  if (sum === null) return 0;
  const value = Number(sum);
  if (!Number.isSafeInteger(value) || BigInt(value) !== BigInt(sum)) {
    throw new RangeError(`A sum of cents past the safe integers: ${sum}`);
  }
  return value;
}
