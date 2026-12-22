import { TransactionKind } from '@prisma/client';
import { z } from 'zod';
import { noNulCharacter } from '../../../common/text.schema.js';

/**
 * The longest notes of a transaction, after trimming: 500 characters hold a
 * note a person writes by hand, and keep a row of the list readable (R3 of
 * the plan of #74, approved by the maintainer).
 */
export const NOTES_MAX_LENGTH = 500;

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
  .check(noNulCharacter)
  .meta({ example: 'Emergency fund' });
