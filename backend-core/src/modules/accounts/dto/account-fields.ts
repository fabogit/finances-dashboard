import { AccountType } from '@prisma/client';
import { z } from 'zod';

/**
 * The longest account name, after trimming. The spec sets no limit; 100
 * characters hold any real bank or account name and keep the lists readable
 * (balances.md § API).
 */
export const ACCOUNT_NAME_MAX_LENGTH = 100;

/** The longest institution name, after trimming, for the same reason. */
export const INSTITUTION_MAX_LENGTH = 100;

/** An account's name: trimmed, not empty, unique per user ignoring case (D-79). */
export const accountNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(ACCOUNT_NAME_MAX_LENGTH)
  .meta({ example: 'Fineco' });

/** What the account is, for grouping in the Net Worth (D-61). */
export const accountTypeSchema = z.enum(AccountType);

/** The bank or broker, for display. */
export const institutionSchema = z
  .string()
  .trim()
  .min(1)
  .max(INSTITUTION_MAX_LENGTH)
  .meta({ example: 'Fineco Bank' });

/** The id of an account in a path. */
export const accountIdSchema = z.uuid();
