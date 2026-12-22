import { applyDecorators, HttpStatus } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';

/**
 * The error codes of the accounts routes, with their status and what they
 * mean. Bodies follow the global exception filter, `{ statusCode, timestamp,
 * path, message, error }`; `error` carries the code.
 */
export const ACCOUNT_ERRORS = {
  ACCOUNT_NOT_FOUND: {
    status: HttpStatus.NOT_FOUND,
    description:
      'No account of the user has this id; the same answer for an account of another user',
  },
  ACCOUNT_NAME_TAKEN: {
    status: HttpStatus.CONFLICT,
    description:
      'Another account has this name, ignoring case and surrounding spaces (D-79)',
  },
  ACCOUNT_CLOSED: {
    status: HttpStatus.CONFLICT,
    description:
      'The account is closed: nothing that moves its balance is accepted until it is reopened (D-115)',
  },
  ACCOUNT_HAS_FUTURE_TRANSACTIONS: {
    status: HttpStatus.CONFLICT,
    description:
      'The account has a transaction dated after today, its starting balance included: move or delete it before closing the account',
  },
  CLOSING_BALANCE_OUT_OF_RANGE: {
    status: HttpStatus.CONFLICT,
    description:
      'The balance to move does not fit in the amount of a transaction (D-59)',
  },
  CATEGORY_REQUIRED: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'The balance of an on-budget account leaves the budget for an off-budget account: categoryId names the category it counts in, as in Actual Budget (D-147)',
  },
  TRANSFER_ACCOUNT_REQUIRED: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'The account has a balance other than 0: transferAccountId names the account it moves to (D-63)',
  },
  TRANSFER_SAME_ACCOUNT: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description: 'transferAccountId is the account being closed',
  },
  UNKNOWN_ACCOUNT: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'transferAccountId names no account of the user; the same answer for an account of another user (D-143)',
  },
  UNKNOWN_CATEGORY: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'categoryId names no category of the user; the same answer for a category of another user, or a group (D-143)',
  },
  COUNTERPART_BEFORE_STARTING_BALANCE: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'The account the balance moves to opens after today: its side of the closing transfer would fall before its starting balance (D-114)',
  },
  CATEGORY_NOT_ALLOWED: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'A category only on a closing transfer that crosses the on/off-budget boundary, on its on-budget side (D-71)',
  },
  ACCOUNT_HAS_GOAL: {
    status: HttpStatus.CONFLICT,
    description:
      'A savings goal uses the account, archived or not; the message names every one: move or delete them first (D-106)',
  },
  ACCOUNT_HAS_TRANSACTIONS: {
    status: HttpStatus.CONFLICT,
    description:
      'The account has transactions other than its starting balance, or a starting balance other than 0: close it, or delete it by force (D-63, D-80)',
  },
  STARTING_BALANCE_AFTER_TRANSACTION: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'The new date falls after a transaction of the account, which would be dated before the starting balance (D-65)',
  },
  DATE_BEFORE_STARTING_BALANCE: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'The date falls before the starting balance: no transaction may be dated there (D-65)',
  },
  ADJUSTMENT_OUT_OF_RANGE: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'The difference does not fit in the amount of a transaction (D-59)',
  },
  ACCOUNT_BUSY: {
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description:
      'Another write held the account lock too long: nothing was written; send the same request again after Retry-After seconds (D-139, D-140)',
  },
} as const;

export type AccountErrorCode = keyof typeof ACCOUNT_ERRORS;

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
export function ApiAccountErrors(...codes: AccountErrorCode[]) {
  const byStatus = new Map<HttpStatus, string[]>();
  for (const code of codes) {
    const { status, description } = ACCOUNT_ERRORS[code];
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
