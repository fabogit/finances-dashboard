import { applyDecorators, HttpStatus } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';

/**
 * The error answers of the accounts routes, by status. Bodies follow the
 * global exception filter, `{ statusCode, timestamp, path, message, error }`;
 * `error` carries the code. Every route documents `400`, the failed
 * validation, whose message starts with the path of the field.
 */
const ERRORS: Partial<Record<HttpStatus, string>> = {
  [HttpStatus.NOT_FOUND]:
    'No account of the user has this id (`error: ACCOUNT_NOT_FOUND`); the same for an account of another user',
  [HttpStatus.CONFLICT]:
    'Another account has this name, ignoring case and surrounding spaces (`error: ACCOUNT_NAME_TAKEN`)',
};

/** Documents the `400` of every route and the listed statuses of this one. */
export function ApiAccountErrors(...statuses: HttpStatus[]) {
  return applyDecorators(
    ApiResponse({
      status: HttpStatus.BAD_REQUEST,
      description:
        'A field fails validation; the message starts with its path (`error: Bad Request`)',
    }),
    ...statuses.map((status) =>
      ApiResponse({ status, description: ERRORS[status] ?? '' }),
    ),
  );
}
