import { applyDecorators, HttpStatus } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';

/**
 * The error codes of the categories routes, with their status and what they
 * mean. Bodies follow the global exception filter, `{ statusCode, timestamp,
 * path, message, error }`; `error` carries the code (D-140).
 */
export const CATEGORY_ERRORS = {
  CATEGORY_GROUP_NOT_FOUND: {
    status: HttpStatus.NOT_FOUND,
    description:
      'No group of the user has this id; the same answer for a group of another user',
  },
  CATEGORY_NOT_FOUND: {
    status: HttpStatus.NOT_FOUND,
    description:
      'No category of the user has this id; the same answer for a category of another user',
  },
  CATEGORY_GROUP_NAME_TAKEN: {
    status: HttpStatus.CONFLICT,
    description:
      'Another group has this name, ignoring case and surrounding spaces (D-79)',
  },
  CATEGORY_NAME_TAKEN: {
    status: HttpStatus.CONFLICT,
    description:
      'The group already has a category with this name, ignoring case and surrounding spaces (D-75, D-79)',
  },
  UNKNOWN_GROUP: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'groupId is not a group of the user: it does not exist, belongs to another user, or is a category (D-27)',
  },
  INCOME_SPENDING_MISMATCH: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'The group of a move, or the target of a deletion, is on the other side of the income/spending line (D-74)',
  },
  UNKNOWN_DELETION_TARGET: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'targetCategoryId is not a category of the user: it does not exist, belongs to another user, or is a group (D-27)',
  },
  DELETION_TARGET_IS_SELF: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description: 'targetCategoryId is the category being deleted',
  },
  DELETION_TARGET_IN_GROUP: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'targetCategoryId is one of the categories of the group being deleted (D-77)',
  },
  EXPENSE_TYPE_ON_INCOME: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'A 50/30/20 classification on a category of an income group: it classifies spending only (D-62, D-74)',
  },
  CATEGORY_BUSY: {
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description:
      'Another write held the rows too long, or the database aborted this write to break a deadlock with another: nothing was written; send the same request again after Retry-After seconds (D-140, D-141)',
  },
} as const;

export type CategoryErrorCode = keyof typeof CATEGORY_ERRORS;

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
export function ApiCategoryErrors(...codes: CategoryErrorCode[]) {
  const byStatus = new Map<HttpStatus, string[]>();
  for (const code of codes) {
    const { status, description } = CATEGORY_ERRORS[code];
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
