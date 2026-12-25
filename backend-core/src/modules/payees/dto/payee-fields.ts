import { z } from 'zod';
import { noNulCharacter } from '../../../common/text.schema.js';

/**
 * The longest name of a payee, after trimming: the same 100 characters as an
 * account or a category name, more than any real name.
 */
export const PAYEE_NAME_MAX_LENGTH = 100;

/**
 * The name of a payee: trimmed, not empty, unique per user ignoring case
 * (D-79).
 */
export const payeeNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(PAYEE_NAME_MAX_LENGTH)
  .check(noNulCharacter);
