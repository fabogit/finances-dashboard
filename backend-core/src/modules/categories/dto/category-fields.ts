import { ExpenseType } from '@prisma/client';
import { z } from 'zod';
import { noNulCharacter } from '../../../common/text.schema.js';

/**
 * The longest name of a category group or of a category, after trimming: the
 * same 100 characters as an account name (balances.md § Edge cases), more than
 * any real label and short enough to keep "Group › Category" readable
 * (categories.md § Names).
 */
export const CATEGORY_NAME_MAX_LENGTH = 100;

/**
 * The name of a group or of a category: trimmed, not empty, unique ignoring
 * case, per user for a group and per group for a category (D-75, D-79).
 */
export const categoryNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(CATEGORY_NAME_MAX_LENGTH)
  .check(noNulCharacter);

/** The 50/30/20 classification of a spending category (D-62). */
export const expenseTypeSchema = z.enum(ExpenseType);

/**
 * The id of a group or of a category, in a path or in a body, in lower case:
 * a UUID is the same in either case, and the database answers it in lower
 * case. Normalised here, once, so that the service and the repository compare
 * and order ids as strings (the keys of the counts, the order of the locks).
 */
export const idSchema = z.uuid().toLowerCase();
