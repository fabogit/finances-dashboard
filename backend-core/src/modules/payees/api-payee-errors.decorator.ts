import { HttpStatus } from '@nestjs/common';
import {
  FilterErrorCode,
  PayeeErrorCode,
} from '../../common/api-error-codes.js';
import { apiErrorsOf } from '../../common/decorators/api-errors.decorator.js';

/** What the payees routes answer: their codes, and those they borrow. */
type PayeesRouteCode =
  | Exclude<PayeeErrorCode, typeof PayeeErrorCode.UNKNOWN_PAYEE>
  | typeof FilterErrorCode.DB_FOREIGN_KEY;

/** The error codes of the payees routes, with their status and what they mean. */
const PAYEE_ERRORS = {
  [PayeeErrorCode.PAYEE_NOT_FOUND]: {
    status: HttpStatus.NOT_FOUND,
    description:
      'No payee of the user has this id; the same answer for a payee of another user',
  },
  [PayeeErrorCode.PAYEE_NAME_TAKEN]: {
    status: HttpStatus.CONFLICT,
    description:
      'Another payee has this name, ignoring case and surrounding spaces (D-79)',
  },
  [PayeeErrorCode.UNKNOWN_DEFAULT_CATEGORY]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'defaultCategoryId is not a category of the user: it does not exist, belongs to another user, or is a group (D-143)',
  },
  [PayeeErrorCode.UNKNOWN_MERGE_TARGET]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'targetPayeeId is not a payee of the user: it does not exist, or belongs to another user (D-143)',
  },
  [PayeeErrorCode.MERGE_TARGET_IS_SELF]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description: 'targetPayeeId is the payee being merged',
  },
  [FilterErrorCode.DB_FOREIGN_KEY]: {
    status: HttpStatus.CONFLICT,
    description:
      'The category of defaultCategoryId was deleted by another request while this one ran: nothing was written (D-143)',
  },
  [PayeeErrorCode.PAYEE_BUSY]: {
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description:
      'The write waited too long for rows that another write held, or the database aborted it to break a deadlock with another: nothing was written; send the same request again after Retry-After seconds (D-140)',
  },
} as const satisfies Record<PayeesRouteCode, unknown>;

/** Documents the errors of a route of the payees module, by their codes. */
export const ApiPayeeErrors = apiErrorsOf(PAYEE_ERRORS);
