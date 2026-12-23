import { HttpStatus } from '@nestjs/common';
import { apiErrorsOf } from '../../common/decorators/api-errors.decorator.js';

/**
 * The error codes of the transactions and transfers routes, with their status
 * and what they mean.
 */
const TRANSACTION_ERRORS = {
  TRANSACTION_NOT_FOUND: {
    status: HttpStatus.NOT_FOUND,
    description:
      'No transaction of the user has this id; the same answer for a transaction of another user',
  },
  STARTING_BALANCE_READ_ONLY: {
    status: HttpStatus.CONFLICT,
    description:
      'The transaction is a starting balance: it changes through PATCH /accounts/:id/starting-balance and is deleted only with its account (D-65)',
  },
  KIND_NOT_CONVERTIBLE: {
    status: HttpStatus.CONFLICT,
    description:
      'Only an ADJUSTMENT converts into a REGULAR transaction (D-69); a transfer or a starting balance does not',
  },
  ACCOUNT_CLOSED: {
    status: HttpStatus.CONFLICT,
    description:
      'An account of the transaction, or of either side of the transfer, is closed. A closed account accepts no new transaction, no deletion, no change of amount or of the date of its transactions, and no new transfer: by hand, from a transaction or by linking. The category, the payee and the notes of its transactions can change, and an ADJUSTMENT can become REGULAR; for the rest, reopen it first (D-115, D-147)',
  },
  UNKNOWN_ACCOUNT: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'An account in the body is not one of the user: it does not exist or belongs to another user (D-143)',
  },
  UNKNOWN_CATEGORY: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'categoryId is not a category of the user: it does not exist, belongs to another user, or is a group (D-27, D-143)',
  },
  UNKNOWN_PAYEE: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'payeeId is not a payee of the user: it does not exist or belongs to another user (D-143)',
  },
  UNKNOWN_TRANSACTION: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'A transaction in the body is not one of the user: it does not exist or belongs to another user (D-143)',
  },
  NOT_TRANSFERABLE: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'Only a REGULAR transaction becomes a side of a transfer: not a starting balance, an adjustment or a side of another transfer',
  },
  DATE_BEFORE_STARTING_BALANCE: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'The date falls before the starting balance of the account: no transaction may be dated there (D-65)',
  },
  COUNTERPART_BEFORE_STARTING_BALANCE: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      "The side generated on the other account would fall before that account's starting balance; the message names the account and its opening date (D-114)",
  },
  TRANSFER_SAME_ACCOUNT: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description: 'The two sides of a transfer would be on the same account',
  },
  CATEGORY_NOT_ALLOWED: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'The transaction may not have a category: a starting balance or an adjustment (D-69), a transaction of an off-budget account (D-96), a transfer that does not cross the on/off-budget boundary or its off-budget side (D-71)',
  },
  PAYEE_NOT_ALLOWED: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'Only a REGULAR transaction has a payee: never a transfer (D-72) nor an adjustment',
  },
  AMOUNTS_NOT_OPPOSITE: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'The two transactions to link do not have opposite amounts other than 0 (TRF-10)',
  },
  NOTES_DIFFER: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'The two transactions to link have different notes: the sides of a transfer share them, so the user makes them the same, or clears one, first (D-146)',
  },
  TRANSFER_AMOUNT_ZERO: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description: 'A side of a transfer cannot be 0',
  },
  TRANSFER_AMOUNT_OUT_OF_RANGE: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'The other side of the transfer would get the opposite amount, which does not fit in an amount (D-59)',
  },
  DB_FOREIGN_KEY: {
    status: HttpStatus.CONFLICT,
    description:
      'The category or the payee of the body was deleted by another request while this one ran: nothing was written (D-143)',
  },
  ACCOUNT_BUSY: {
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description:
      'Another write held the account lock too long, the database aborted this write to break a deadlock with another, or the accounts of the transaction changed twice meanwhile: nothing was written; send the same request again after Retry-After seconds (D-139, D-140, D-141, D-144)',
  },
} as const;

/** Documents the errors of a route of the transactions module, by their codes. */
export const ApiTransactionErrors = apiErrorsOf(TRANSACTION_ERRORS);
