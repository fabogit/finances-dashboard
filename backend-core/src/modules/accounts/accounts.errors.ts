import type {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { AccountErrorCode } from '../../common/api-error-codes.js';
import {
  conflict,
  notFound,
  unprocessable,
} from '../../common/api-exceptions.js';
import { ResourceBusyException } from '../../common/resource-busy.js';

/**
 * Errors of the accounts module. The repository throws domain errors, which
 * know nothing of HTTP; the service turns them, and its own rule violations,
 * into HTTP exceptions whose `error` is a stable code the client can test
 * (`ACCOUNT_NOT_FOUND`), passed through by the global exception filter.
 */

/** Another account of the user has the same name key (D-79, D-110). */
export class AccountNameTakenError extends Error {
  constructor() {
    super('An account with this name already exists');
    this.name = 'AccountNameTakenError';
  }
}

/**
 * The repository found no account of the user with the id; `ids` lists the
 * ones missing when the lock was asked for several (AccountLock), so that a
 * caller can name the field that referenced them.
 */
export class AccountMissingError extends Error {
  constructor(readonly ids: string[] = []) {
    super('Account not found');
    this.name = 'AccountMissingError';
  }
}

/**
 * The default import template asked for is not one of the user: it does not
 * exist, belongs to another user, or was deleted meanwhile.
 */
export class DefaultTemplateMissingError extends Error {
  constructor() {
    super('Default import template not found');
    this.name = 'DefaultTemplateMissingError';
  }
}

/**
 * The other sides of an account's transfers include an account that the
 * forced deletion did not lock: a transfer was written between the read that
 * chose the locks and the read under them. The deletion starts again once,
 * then answers ACCOUNT_BUSY (D-144, D-147).
 */
export class CounterpartAccountsChangedError extends Error {
  constructor() {
    super('The accounts of the other sides of the transfers changed');
    this.name = 'CounterpartAccountsChangedError';
  }
}

/**
 * The write under the account lock gave up and wrote nothing: another write
 * held a row it needed past ROW_LOCK_TIMEOUT_MS, the transaction could not
 * start or finish in time, or the database aborted it to break a deadlock
 * (D-139, D-141; src/common/row-lock.ts).
 */
export class AccountBusyError extends Error {
  constructor() {
    super('The account is busy with another write');
    this.name = 'AccountBusyError';
  }
}

/**
 * The account does not exist, or belongs to another user: the same answer
 * for both, so it tells nothing about other users' rows (D-48, D-130).
 */
export function accountNotFound(): NotFoundException {
  return notFound('Account not found', AccountErrorCode.ACCOUNT_NOT_FOUND);
}

/**
 * The account is closed: nothing that moves its balance is accepted until it
 * is reopened (D-115).
 */
export function accountClosed(name?: string): ConflictException {
  const account = name === undefined ? 'The account' : `The account "${name}"`;
  return conflict(
    `${account} is closed: reopen it first (D-115)`,
    AccountErrorCode.ACCOUNT_CLOSED,
  );
}

/**
 * The account has a transaction dated after today, its starting balance
 * included: closing it now would leave a balance that moves later on a
 * closed account. The user moves or deletes that transaction first.
 */
export function accountHasFutureTransactions(today: string): ConflictException {
  return conflict(
    `The account has a transaction dated after today, ${today}: move it to today or earlier, or delete it, then close the account`,
    AccountErrorCode.ACCOUNT_HAS_FUTURE_TRANSACTIONS,
  );
}

/** A balance other than 0 is moved to another account, which the body must name (D-63). */
export function transferAccountRequired(
  balance: number,
): UnprocessableEntityException {
  return unprocessable(
    `transferAccountId: the account has a balance of ${balance} cents to move to another account (D-63)`,
    AccountErrorCode.TRANSFER_ACCOUNT_REQUIRED,
  );
}

/**
 * Closing an on-budget account into an off-budget one moves its balance out
 * of the budget: that transfer counts as spending or income (D-71), so its
 * category is asked for, as Actual Budget's closing dialog asks for it
 * (D-147). The other way round, into the budget, it is not.
 */
export function closingCategoryRequired(): UnprocessableEntityException {
  return unprocessable(
    'categoryId: the balance leaves the budget for an off-budget account, so the closing transfer needs a category (D-147)',
    AccountErrorCode.CATEGORY_REQUIRED,
  );
}

/**
 * The balance to move does not fit in the amount of a transaction (D-59), so
 * no closing transfer can carry it; no value of the body changes that.
 */
export function closingBalanceOutOfRange(balance: number): ConflictException {
  return conflict(
    `The balance of ${balance} cents does not fit in the amount of a transaction (D-59): it cannot be moved by one closing transfer`,
    AccountErrorCode.CLOSING_BALANCE_OUT_OF_RANGE,
  );
}

/**
 * The account has transactions other than its starting balance, or a starting
 * balance other than 0, so deleting it would change past balances and the past
 * Net Worth: it is closed instead, or deleted by force (D-63, D-80).
 */
export function accountHasTransactions(): ConflictException {
  return conflict(
    'The account has transactions, or a starting balance other than 0: close it, or delete it with its transactions by a forced deletion (D-63, D-80)',
    AccountErrorCode.ACCOUNT_HAS_TRANSACTIONS,
  );
}

/**
 * Savings goals use the account, archived ones too: it cannot be deleted, with
 * or without force, until each goal is moved to another account or deleted
 * (D-106, GOL-8). The message names them; the foreign key, which names
 * nothing, stays as the fallback.
 */
export function accountHasGoal(names: string[]): ConflictException {
  const goals = names.map((name) => `"${name}"`).join(', ');
  return conflict(
    `The savings ${names.length === 1 ? 'goal' : 'goals'} ${goals} ${names.length === 1 ? 'uses' : 'use'} this account: move ${names.length === 1 ? 'it' : 'them'} to another account or delete ${names.length === 1 ? 'it' : 'them'} first (D-106)`,
    AccountErrorCode.ACCOUNT_HAS_GOAL,
  );
}

/**
 * The new date of the starting balance falls after a transaction of the
 * account, which would then be dated before it (D-65).
 */
export function startingBalanceAfterTransaction(
  transactionDate: string,
  date: string,
): UnprocessableEntityException {
  return unprocessable(
    `date: the account has a transaction dated ${transactionDate}, before ${date}; no transaction may be dated before the starting balance (D-65)`,
    AccountErrorCode.STARTING_BALANCE_AFTER_TRANSACTION,
  );
}

/** The date falls before the starting balance: no transaction may be dated there (D-65). */
export function dateBeforeStartingBalance(
  date: string,
  start: string,
): UnprocessableEntityException {
  return unprocessable(
    `date: ${date} is before the starting balance of ${start} (D-65)`,
    AccountErrorCode.DATE_BEFORE_STARTING_BALANCE,
  );
}

/** The difference does not fit in the amount of a transaction (D-59). */
export function adjustmentOutOfRange(
  difference: number,
): UnprocessableEntityException {
  return unprocessable(
    `balance: the difference of ${difference} cents does not fit in the amount of a transaction (D-59)`,
    AccountErrorCode.ADJUSTMENT_OUT_OF_RANGE,
  );
}

/**
 * 503, nothing written, the same request can be sent again (D-140): for an
 * AccountBusyError, or when the accounts to lock changed twice while the write
 * waited (D-144, D-147).
 */
export function accountBusy(): ResourceBusyException {
  return new ResourceBusyException(
    'The account is busy with another write: retry (D-139)',
    AccountErrorCode.ACCOUNT_BUSY,
  );
}

/**
 * The default template is not an import template of the user: the same answer
 * when it does not exist and when it belongs to another user (D-143).
 */
export function unknownDefaultImportTemplate(): UnprocessableEntityException {
  return unprocessable(
    'defaultImportTemplateId: no import template of the user has this id',
    AccountErrorCode.UNKNOWN_DEFAULT_IMPORT_TEMPLATE,
  );
}
