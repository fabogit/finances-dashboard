import { HttpStatus } from '@nestjs/common';
import {
  AccountErrorCode,
  CategoryErrorCode,
  PayeeErrorCode,
  RuleErrorCode,
  TransactionErrorCode,
} from '../../common/api-error-codes.js';
import { apiErrorsOf } from '../../common/decorators/api-errors.decorator.js';

/** What the routes of the rules answer: their codes, and those they borrow. */
type RulesRouteCode =
  | RuleErrorCode
  | typeof AccountErrorCode.ACCOUNT_BUSY
  | typeof AccountErrorCode.UNKNOWN_ACCOUNT
  | typeof CategoryErrorCode.UNKNOWN_CATEGORY
  | typeof PayeeErrorCode.UNKNOWN_PAYEE
  | typeof TransactionErrorCode.UNKNOWN_TRANSACTION;

/** The error codes of the routes of the rules, with their status and meaning. */
const RULE_ERRORS = {
  [RuleErrorCode.RULE_NOT_FOUND]: {
    status: HttpStatus.NOT_FOUND,
    description:
      'No rule of the user has this id; the same answer for a rule of another user',
  },
  [RuleErrorCode.PREVIEW_OUTDATED]: {
    status: HttpStatus.CONFLICT,
    description:
      'A transaction of the request changed since the preview, or the rules now give it something else: nothing was written; ask for the preview again',
  },
  [AccountErrorCode.UNKNOWN_ACCOUNT]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'An account of a condition or of the transfer is not one of the user: it does not exist, or belongs to another user (D-143). A closed account is accepted',
  },
  [CategoryErrorCode.UNKNOWN_CATEGORY]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'The category to set is not one of the user: it does not exist, belongs to another user, or is a group (D-143)',
  },
  [PayeeErrorCode.UNKNOWN_PAYEE]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'A payee of a condition or to set is not one of the user: it does not exist, was deleted, or belongs to another user (D-143)',
  },
  [RuleErrorCode.UNKNOWN_RULE]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'A rule of the body is not one of the user: it does not exist, or belongs to another user (D-143)',
  },
  [TransactionErrorCode.UNKNOWN_TRANSACTION]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'A transaction of the body is not one of the user: it does not exist, was deleted, or belongs to another user (D-143)',
  },
  [RuleErrorCode.RULES_BUSY]: {
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description:
      'The write waited too long for rows that another write held, or the database aborted it to break a deadlock with another: nothing was written; send the same request again after Retry-After seconds (D-140)',
  },
  [AccountErrorCode.ACCOUNT_BUSY]: {
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description:
      'Another write held the accounts of the transactions, or rows they need, for too long: nothing was written; send the same request again after Retry-After seconds (D-139, D-140)',
  },
} as const satisfies Record<RulesRouteCode, unknown>;

/** Documents the errors of a route of the rules module, by their codes. */
export const ApiRuleErrors = apiErrorsOf(RULE_ERRORS);
