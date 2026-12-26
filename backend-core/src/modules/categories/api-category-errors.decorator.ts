import { HttpStatus } from '@nestjs/common';
import {
  CategoryErrorCode,
  FilterErrorCode,
} from '../../common/api-error-codes.js';
import { apiErrorsOf } from '../../common/decorators/api-errors.decorator.js';

/** What the category routes answer: their codes, and those they borrow. */
type CategoriesRouteCode =
  | Exclude<CategoryErrorCode, typeof CategoryErrorCode.UNKNOWN_CATEGORY>
  | typeof FilterErrorCode.DB_FOREIGN_KEY;

/**
 * The error codes of the categories routes, with their status and what they
 * mean.
 */
const CATEGORY_ERRORS = {
  [CategoryErrorCode.CATEGORY_GROUP_NOT_FOUND]: {
    status: HttpStatus.NOT_FOUND,
    description:
      'No group of the user has this id; the same answer for a group of another user',
  },
  [CategoryErrorCode.CATEGORY_NOT_FOUND]: {
    status: HttpStatus.NOT_FOUND,
    description:
      'No category of the user has this id; the same answer for a category of another user',
  },
  [CategoryErrorCode.CATEGORY_GROUP_NAME_TAKEN]: {
    status: HttpStatus.CONFLICT,
    description:
      'Another group has this name, ignoring case and surrounding spaces (D-79)',
  },
  [CategoryErrorCode.CATEGORY_NAME_TAKEN]: {
    status: HttpStatus.CONFLICT,
    description:
      'The group already has a category with this name, ignoring case and surrounding spaces (D-75, D-79)',
  },
  [CategoryErrorCode.UNKNOWN_GROUP]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'groupId is not a group of the user: it does not exist, belongs to another user, or is a category (D-27)',
  },
  [CategoryErrorCode.INCOME_SPENDING_MISMATCH]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'The group of a move, or the target of a deletion, is on the other side of the income/spending line (D-74)',
  },
  [CategoryErrorCode.UNKNOWN_DELETION_TARGET]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'targetCategoryId is not a category of the user: it does not exist, belongs to another user, or is a group (D-27)',
  },
  [CategoryErrorCode.DELETION_TARGET_IS_SELF]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description: 'targetCategoryId is the category being deleted',
  },
  [CategoryErrorCode.DELETION_TARGET_IN_GROUP]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'targetCategoryId is one of the categories of the group being deleted (D-77)',
  },
  [CategoryErrorCode.EXPENSE_TYPE_ON_INCOME]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'A 50/30/20 classification on a category of an income group: it classifies spending only (D-142)',
  },
  [FilterErrorCode.DB_FOREIGN_KEY]: {
    status: HttpStatus.CONFLICT,
    description:
      'The group of groupId was deleted by another request while this one ran: nothing was written (D-143)',
  },
  [CategoryErrorCode.CATEGORY_BUSY]: {
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description:
      'A deletion waited too long for rows that another write held, or the database aborted this write to break a deadlock with another: nothing was written; send the same request again after Retry-After seconds (D-140, D-141)',
  },
} as const satisfies Record<CategoriesRouteCode, unknown>;

/** Documents the errors of a route of the categories module, by their codes. */
export const ApiCategoryErrors = apiErrorsOf(CATEGORY_ERRORS);
