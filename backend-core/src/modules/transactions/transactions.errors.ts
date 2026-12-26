import type {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { TransactionField } from './dto/transaction-fields.js';
import {
  AccountErrorCode,
  CategoryErrorCode,
  PayeeErrorCode,
  TransactionErrorCode,
} from '../../common/api-error-codes.js';
import {
  conflict,
  notFound,
  unprocessable,
} from '../../common/api-exceptions.js';

type BodyField = (typeof TransactionField)[keyof typeof TransactionField];

/**
 * The field that an error names: of a body, of one item of a list
 * (`transactionIds.0`), or the one of the close of an account.
 */
export type TransactionErrorField =
  | BodyField
  | `${BodyField}.${number}`
  | 'transferAccountId';

/**
 * Errors of the transactions module, as HTTP exceptions whose `error` is a
 * stable code the client can test, passed through by the global exception
 * filter (D-140). The repository throws no error of its own: the account lock
 * throws those of the accounts module (AccountMissingError, AccountBusyError),
 * which the service turns into these, or into `ACCOUNT_BUSY`.
 */

/**
 * The transaction does not exist, or belongs to another user: the same answer
 * for both, so it tells nothing about other users' rows (D-48, D-130).
 */
export function transactionNotFound(): NotFoundException {
  return notFound(
    'Transaction not found',
    TransactionErrorCode.TRANSACTION_NOT_FOUND,
  );
}

/** The codes of a reference in the body that no row of the user has (D-143). */
export type UnknownReferenceCode =
  | typeof AccountErrorCode.UNKNOWN_ACCOUNT
  | typeof CategoryErrorCode.UNKNOWN_CATEGORY
  | typeof PayeeErrorCode.UNKNOWN_PAYEE
  | typeof TransactionErrorCode.UNKNOWN_TRANSACTION;

const REFERENCE_NAMES: Record<UnknownReferenceCode, string> = {
  [AccountErrorCode.UNKNOWN_ACCOUNT]: 'account',
  [CategoryErrorCode.UNKNOWN_CATEGORY]: 'category',
  [PayeeErrorCode.UNKNOWN_PAYEE]: 'payee',
  [TransactionErrorCode.UNKNOWN_TRANSACTION]: 'transaction',
};

/**
 * A reference in the body names no row of the user: the same answer for a
 * row that does not exist and for a row of another user, naming the field
 * (D-140, D-143). The id of a category group is no category (CAT-1).
 */
export function unknownReference(
  field: TransactionErrorField,
  code: UnknownReferenceCode,
): UnprocessableEntityException {
  return unprocessable(
    `${field}: no ${REFERENCE_NAMES[code]} of the user has this id`,
    code,
  );
}

/** The category may not be on this transaction (D-69, D-71, D-96). */
export function categoryNotAllowed(
  reason: string,
): UnprocessableEntityException {
  return unprocessable(
    `categoryId: ${reason}`,
    TransactionErrorCode.CATEGORY_NOT_ALLOWED,
  );
}

/** The payee may not be on this transaction (D-72, data model § Transaction). */
export function payeeNotAllowed(reason: string): UnprocessableEntityException {
  return unprocessable(
    `payeeId: ${reason}`,
    TransactionErrorCode.PAYEE_NOT_ALLOWED,
  );
}

/**
 * The set of accounts of a transaction changed between the read that chose
 * the locks and the read under them: it became a side of a transfer, or
 * stopped being one. The write starts again once, then answers ACCOUNT_BUSY.
 */
export class LockedAccountsChangedError extends Error {
  constructor() {
    super('The accounts of the transaction changed while it was being locked');
    this.name = 'LockedAccountsChangedError';
  }
}

/**
 * A starting balance is changed only through its account, and never deleted
 * on its own (D-65): no route of this module writes one.
 */
export function startingBalanceReadOnly(): ConflictException {
  return conflict(
    'A starting balance is changed through PATCH /accounts/:id/starting-balance and deleted only with its account (D-65)',
    TransactionErrorCode.STARTING_BALANCE_READ_ONLY,
  );
}

/** Only an ADJUSTMENT converts into a REGULAR transaction (D-69). */
export function kindNotConvertible(kind: string): ConflictException {
  return conflict(
    `kind: a ${kind} cannot become REGULAR; only an ADJUSTMENT converts (D-69)`,
    TransactionErrorCode.KIND_NOT_CONVERTIBLE,
  );
}

/**
 * A side of a transfer cannot be 0: there would be nothing to move (D-145).
 * `field` is the one the body has: the amount, or the transaction it is of.
 */
export function transferAmountZero(
  field: TransactionErrorField = TransactionField.AMOUNT,
): UnprocessableEntityException {
  return unprocessable(
    `${field}: a transfer moves an amount other than 0`,
    TransactionErrorCode.TRANSFER_AMOUNT_ZERO,
  );
}

/**
 * The opposite of the amount, which the other side of the transfer would
 * get, does not fit in an amount (D-59): only −21,474,836.48.
 * `field` as in `transferAmountZero`.
 */
export function transferAmountOutOfRange(
  field: TransactionErrorField = TransactionField.AMOUNT,
): UnprocessableEntityException {
  return unprocessable(
    `${field}: the other side of the transfer would get the opposite, which does not fit in an amount (D-59)`,
    TransactionErrorCode.TRANSFER_AMOUNT_OUT_OF_RANGE,
  );
}

/** The two sides of a transfer would be on the same account (TRF-8). */
export function transferSameAccount(
  field: TransactionErrorField,
): UnprocessableEntityException {
  return unprocessable(
    `${field}: the two sides of a transfer are on different accounts`,
    TransactionErrorCode.TRANSFER_SAME_ACCOUNT,
  );
}

/**
 * The side generated on the other account would fall before its starting
 * balance, which already holds every movement before its date: the message
 * names the account and its opening date (D-114, TRF-11).
 */
export function counterpartBeforeStartingBalance(
  date: string,
  account: string,
  start: string,
  field: TransactionErrorField = TransactionField.DATE,
): UnprocessableEntityException {
  return unprocessable(
    `${field}: ${date} is before the starting balance of "${account}", which opens on ${start}; move that starting balance back first (D-114)`,
    TransactionErrorCode.COUNTERPART_BEFORE_STARTING_BALANCE,
  );
}

/**
 * Only a REGULAR transaction becomes a side of a transfer: a starting
 * balance, an adjustment or a side of another transfer does not (D-145).
 */
export function notTransferable(
  field: TransactionErrorField,
  kind: string,
): UnprocessableEntityException {
  return unprocessable(
    `${field}: a ${kind} cannot become a side of a transfer; only a REGULAR transaction does`,
    TransactionErrorCode.NOT_TRANSFERABLE,
  );
}

/**
 * Two transactions are linked as a transfer only with opposite amounts other
 * than 0 (TRF-10, D-145).
 */
export function amountsNotOpposite(): UnprocessableEntityException {
  return unprocessable(
    'transactionIds: the two transactions of a transfer have opposite amounts other than 0',
    TransactionErrorCode.AMOUNTS_NOT_OPPOSITE,
  );
}

/**
 * Two transactions with different notes are not linked: the sides of a
 * transfer always have the same notes (D-73), and neither note is dropped
 * silently; the user makes them the same, or clears one, first (D-146).
 */
export function notesDiffer(): UnprocessableEntityException {
  return unprocessable(
    'transactionIds: the two transactions have different notes; make them the same, or clear one, before linking them (D-146)',
    TransactionErrorCode.NOTES_DIFFER,
  );
}
