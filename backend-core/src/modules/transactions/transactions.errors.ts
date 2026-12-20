import {
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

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
  return new NotFoundException(
    'Transaction not found',
    'TRANSACTION_NOT_FOUND',
  );
}

/** The codes of a reference in the body that no row of the user has (D-143). */
export type UnknownReferenceCode =
  | 'UNKNOWN_ACCOUNT'
  | 'UNKNOWN_CATEGORY'
  | 'UNKNOWN_PAYEE'
  | 'UNKNOWN_TRANSACTION';

const REFERENCE_NAMES: Record<UnknownReferenceCode, string> = {
  UNKNOWN_ACCOUNT: 'account',
  UNKNOWN_CATEGORY: 'category',
  UNKNOWN_PAYEE: 'payee',
  UNKNOWN_TRANSACTION: 'transaction',
};

/**
 * A reference in the body names no row of the user: the same answer for a
 * row that does not exist and for a row of another user, naming the field
 * (D-140, D-143). The id of a category group is no category (CAT-1).
 */
export function unknownReference(
  field: string,
  code: UnknownReferenceCode,
): UnprocessableEntityException {
  return new UnprocessableEntityException(
    `${field}: no ${REFERENCE_NAMES[code]} of the user has this id`,
    code,
  );
}

/** The category may not be on this transaction (D-69, D-71, D-96). */
export function categoryNotAllowed(
  reason: string,
): UnprocessableEntityException {
  return new UnprocessableEntityException(
    `categoryId: ${reason}`,
    'CATEGORY_NOT_ALLOWED',
  );
}

/** The payee may not be on this transaction (D-72, K-Q12). */
export function payeeNotAllowed(reason: string): UnprocessableEntityException {
  return new UnprocessableEntityException(
    `payeeId: ${reason}`,
    'PAYEE_NOT_ALLOWED',
  );
}
