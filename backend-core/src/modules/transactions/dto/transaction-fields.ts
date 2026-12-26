import { TransactionKind } from '@prisma/client';
import { z } from 'zod';
import { noNulCharacter } from '../../../common/text.schema.js';
import type { CreateTransactionDto } from './create-transaction.dto.js';
import type { CreateTransferDto } from './create-transfer.dto.js';
import type { LinkTransferDto } from './link-transfer.dto.js';
import type { TransferFromTransactionDto } from './transfer-from-transaction.dto.js';

/**
 * The longest notes of a transaction, after trimming: 500 characters hold a
 * note a person writes by hand, and keep a row of the list readable
 * (balances.md § API).
 */
export const NOTES_MAX_LENGTH = 500;

/** The fields of the transaction bodies that code passes around by name. */
export const TransactionField = {
  ACCOUNT: 'accountId',
  AMOUNT: 'amount',
  CATEGORY: 'categoryId',
  DATE: 'date',
  FROM_ACCOUNT: 'fromAccountId',
  PAYEE: 'payeeId',
  TO_ACCOUNT: 'toAccountId',
  TRANSACTION: 'transactionId',
  TRANSACTIONS: 'transactionIds',
} as const satisfies Record<
  string,
  | keyof CreateTransactionDto
  | keyof CreateTransferDto
  | keyof LinkTransferDto
  | keyof TransferFromTransactionDto
>;

/** What a transaction is (D-25, ADR-0008). */
export const transactionKindSchema = z.enum(TransactionKind).meta({
  description:
    'REGULAR: income or spending, or neither on an off-budget account (D-96); TRANSFER: one side of a transfer between two accounts of the user; STARTING_BALANCE: the balance an account opens with; ADJUSTMENT: a change of value with no real movement',
});

/** Plain free text; empty after trimming is refused, `null` clears it in an update. */
export const notesSchema = z
  .string()
  .trim()
  .min(1)
  .max(NOTES_MAX_LENGTH)
  .check(noNulCharacter)
  .meta({ description: 'Free text', example: 'Emergency fund' });
