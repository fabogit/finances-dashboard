import { applyDecorators, HttpStatus } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';

/**
 * The error codes of the transactions and transfers routes, with their status
 * and what they mean. Bodies follow the global exception filter,
 * `{ statusCode, timestamp, path, message, error }`; `error` carries the code
 * (D-140).
 */
export const TRANSACTION_ERRORS = {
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
      'An account the write would move the balance of is closed, on either side of a transfer: only the category, the payee and the notes of its transactions change; reopen it first (D-115)',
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
  ACCOUNT_BUSY: {
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description:
      'Another write held the account lock too long, or the database aborted this write to break a deadlock with another: nothing was written; send the same request again after Retry-After seconds (D-139, D-140, D-141)',
  },
} as const;

export type TransactionErrorCode = keyof typeof TRANSACTION_ERRORS;

/** The header of a 503 for a busy resource (D-140). */
const RETRY_AFTER_HEADER = {
  'Retry-After': {
    description: 'Seconds to wait before sending the same request again',
    schema: { type: 'integer' },
  },
};

/**
 * Documents the `400` every route answers to a failed validation, whose
 * message starts with the path of the field, and the given error codes,
 * grouped by status; a 503 with its `Retry-After` header.
 */
export function ApiTransactionErrors(...codes: TransactionErrorCode[]) {
  const byStatus = new Map<HttpStatus, string[]>();
  for (const code of codes) {
    const { status, description } = TRANSACTION_ERRORS[code];
    byStatus.set(status, [
      ...(byStatus.get(status) ?? []),
      `\`error: ${code}\`: ${description}`,
    ]);
  }
  return applyDecorators(
    ApiResponse({
      status: HttpStatus.BAD_REQUEST,
      description:
        'A field fails validation; the message starts with its path (`error: Bad Request`)',
    }),
    ...[...byStatus].map(([status, lines]) =>
      ApiResponse({
        status,
        description: lines.join('; '),
        headers:
          status === HttpStatus.SERVICE_UNAVAILABLE
            ? RETRY_AFTER_HEADER
            : undefined,
      }),
    ),
  );
}
