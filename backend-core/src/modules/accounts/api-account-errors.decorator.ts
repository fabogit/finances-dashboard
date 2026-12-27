import { HttpStatus } from '@nestjs/common';
import {
  AccountErrorCode,
  CategoryErrorCode,
  FilterErrorCode,
  TransactionErrorCode,
} from '../../common/api-error-codes.js';
import { apiErrorsOf } from '../../common/decorators/api-errors.decorator.js';

/** What the accounts routes answer: their codes, and those they borrow. */
type AccountsRouteCode =
  | AccountErrorCode
  | typeof CategoryErrorCode.UNKNOWN_CATEGORY
  | typeof FilterErrorCode.DB_FOREIGN_KEY
  | typeof TransactionErrorCode.CATEGORY_NOT_ALLOWED
  | typeof TransactionErrorCode.COUNTERPART_BEFORE_STARTING_BALANCE
  | typeof TransactionErrorCode.TRANSFER_SAME_ACCOUNT;

/**
 * The error codes of the accounts routes, with their status and what they
 * mean.
 */
const ACCOUNT_ERRORS = {
  [AccountErrorCode.ACCOUNT_NOT_FOUND]: {
    status: HttpStatus.NOT_FOUND,
    description:
      'No account of the user has this id; the same answer for an account of another user',
  },
  [AccountErrorCode.ACCOUNT_NAME_TAKEN]: {
    status: HttpStatus.CONFLICT,
    description:
      'Another account has this name, ignoring case and surrounding spaces (D-79)',
  },
  [AccountErrorCode.ACCOUNT_CLOSED]: {
    status: HttpStatus.CONFLICT,
    description:
      'The account is closed: nothing that moves its balance is accepted until it is reopened (D-115). When an account is being closed, it can also be the account of transferAccountId: the message then gives its name (D-147)',
  },
  [AccountErrorCode.ACCOUNT_HAS_FUTURE_TRANSACTIONS]: {
    status: HttpStatus.CONFLICT,
    description:
      'The account has a transaction dated after today, its starting balance included: move or delete it before closing the account',
  },
  [AccountErrorCode.CLOSING_BALANCE_OUT_OF_RANGE]: {
    status: HttpStatus.CONFLICT,
    description:
      'The balance to move does not fit in the amount of a transaction (D-59)',
  },
  [AccountErrorCode.CATEGORY_REQUIRED]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'The balance of an on-budget account leaves the budget for an off-budget account: categoryId names the category it counts in, as in Actual Budget (D-147)',
  },
  [AccountErrorCode.TRANSFER_ACCOUNT_REQUIRED]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'The account has a balance other than 0: transferAccountId names the account it moves to (D-63)',
  },
  [TransactionErrorCode.TRANSFER_SAME_ACCOUNT]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description: 'transferAccountId is the account being closed',
  },
  [AccountErrorCode.UNKNOWN_ACCOUNT]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'transferAccountId names no account of the user; the same answer for an account of another user (D-143)',
  },
  [AccountErrorCode.UNKNOWN_DEFAULT_IMPORT_TEMPLATE]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'defaultImportTemplateId names no import template of the user; the same answer for a template of another user, or one deleted meanwhile (D-143)',
  },
  [CategoryErrorCode.UNKNOWN_CATEGORY]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'categoryId names no category of the user; the same answer for a category of another user, or a group (D-143)',
  },
  [TransactionErrorCode.COUNTERPART_BEFORE_STARTING_BALANCE]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'The account the balance moves to opens after today: its side of the closing transfer would fall before its starting balance (D-114)',
  },
  [TransactionErrorCode.CATEGORY_NOT_ALLOWED]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'A category only on a closing transfer that crosses the on/off-budget boundary, on its on-budget side (D-71)',
  },
  [AccountErrorCode.ACCOUNT_HAS_GOAL]: {
    status: HttpStatus.CONFLICT,
    description:
      'A savings goal uses the account, archived or not; the message names every one: move or delete them first (D-106)',
  },
  [AccountErrorCode.ACCOUNT_HAS_TRANSACTIONS]: {
    status: HttpStatus.CONFLICT,
    description:
      'The account has transactions other than its starting balance, or a starting balance other than 0: close it, or delete it by force (D-63, D-80)',
  },
  [AccountErrorCode.STARTING_BALANCE_AFTER_TRANSACTION]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'The new date falls after a transaction of the account, which would be dated before the starting balance (D-65)',
  },
  [AccountErrorCode.DATE_BEFORE_STARTING_BALANCE]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'The date falls before the starting balance: no transaction may be dated there (D-65)',
  },
  [AccountErrorCode.ADJUSTMENT_OUT_OF_RANGE]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'The difference does not fit in the amount of a transaction (D-59)',
  },
  [FilterErrorCode.DB_FOREIGN_KEY]: {
    status: HttpStatus.CONFLICT,
    description:
      'The category of categoryId was deleted by another request while this one ran: nothing was written (D-143)',
  },
  [AccountErrorCode.ACCOUNT_BUSY]: {
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description:
      'Another write held the account lock too long, the database aborted this write to break a deadlock with another, or the accounts to lock for a forced deletion changed twice meanwhile: nothing was written; send the same request again after Retry-After seconds (D-139, D-140, D-141, D-147)',
  },
} as const satisfies Record<AccountsRouteCode, unknown>;

/** Documents the errors of a route of the accounts module, by their codes. */
export const ApiAccountErrors = apiErrorsOf(ACCOUNT_ERRORS);
