import { AccountType } from '@prisma/client';
import { z } from 'zod';
import { noNulCharacter } from '../../../common/text.schema.js';

/**
 * The longest account name, after trimming: 100 characters hold any real bank
 * or account name and keep the lists readable (balances.md § Edge cases).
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
  .check(noNulCharacter)
  .meta({ example: 'Fineco' });

/** What the account is, for grouping in the Net Worth (D-61). */
export const accountTypeSchema = z.enum(AccountType).meta({
  description:
    'What the account is, for grouping in the Net Worth; it changes no rule (D-61)',
});

/** The bank or broker, for display. */
export const institutionSchema = z
  .string()
  .trim()
  .min(1)
  .max(INSTITUTION_MAX_LENGTH)
  .check(noNulCharacter)
  .meta({
    description: 'The bank or broker, for display',
    example: 'Fineco Bank',
  });
