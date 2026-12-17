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
} as const;

export type AccountErrorCode = keyof typeof ACCOUNT_ERRORS;

/**
 * Documents the `400` every route answers to a failed validation, whose
 * message starts with the path of the field, and the given error codes,
 * grouped by status.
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
      ApiResponse({ status, description: lines.join('; ') }),
    ),
  );
}
