import { TransactionKind } from '@prisma/client';
import { z } from 'zod';

/**
 * The longest notes of a transaction, after trimming: 500 characters hold a
 * note a person writes by hand, and keep a row of the list readable (R3 of
 * the plan of #74, approved by the maintainer).
 */
export const NOTES_MAX_LENGTH = 500;

/**
 * Refuses a NUL character, which PostgreSQL text cannot hold: as a field of
 * the request (`400`), not as the database error it would end in.
 */
export const noNulCharacter = {
  check: (value: string) => !value.includes('\u0000'),
  error: 'must not contain a NUL character',
} as const;

/** The id of a transaction in a path. */
export const transactionIdSchema = z.uuid();

/** What a transaction is (D-25, ADR-0008). */
export const transactionKindSchema = z.enum(TransactionKind);

/** Plain free text; empty after trimming is refused, `null` clears it in an update. */
export const notesSchema = z
  .string()
  .trim()
  .min(1)
  .max(NOTES_MAX_LENGTH)
  .refine(noNulCharacter.check, { error: noNulCharacter.error })
  .meta({ example: 'Emergency fund' });
