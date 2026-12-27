import type {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PayeeErrorCode } from '../../common/api-error-codes.js';
import {
  conflict,
  notFound,
  unprocessable,
} from '../../common/api-exceptions.js';
import { ResourceBusyException } from '../../common/resource-busy.js';

/*
 * Errors of the payees module. The repository throws domain errors, which
 * know nothing of HTTP; the service turns them, and its own rule violations,
 * into HTTP exceptions whose `error` is a stable code (D-140). The global
 * filter logs the message of a 4xx, so no message holds the name of a payee.
 */

/** Another payee of the user has the same name key (D-79, D-110). */
export class PayeeNameTakenError extends Error {
  constructor() {
    super('A payee with this name already exists');
    this.name = 'PayeeNameTakenError';
  }
}

/** The repository found no payee of the user with the id. */
export class PayeeMissingError extends Error {
  constructor() {
    super('Payee not found');
    this.name = 'PayeeMissingError';
  }
}

/**
 * A write gave up and wrote nothing: another write held a row it needed past
 * ROW_LOCK_TIMEOUT_MS, its transaction could not start or finish in time, or
 * the database aborted it to break a deadlock (src/common/row-lock.ts).
 */
export class PayeeBusyError extends Error {
  constructor() {
    super('The payee is busy with another write');
    this.name = 'PayeeBusyError';
  }
}

/** 503 with `Retry-After`: the same request can be sent again (D-140). */
export function payeeBusy(): ResourceBusyException {
  return new ResourceBusyException(
    'The payee is busy with another write: retry',
    PayeeErrorCode.PAYEE_BUSY,
  );
}

/** A payee name is unique per user, ignoring case and surrounding spaces (D-79). */
export function payeeNameTaken(): ConflictException {
  return conflict(
    'name: a payee with this name already exists',
    PayeeErrorCode.PAYEE_NAME_TAKEN,
  );
}

/**
 * The payee of the path does not exist, or belongs to another user: the same
 * answer for both (D-48, D-130).
 */
export function payeeNotFound(): NotFoundException {
  return notFound('Payee not found', PayeeErrorCode.PAYEE_NOT_FOUND);
}

/**
 * The default category is not a category of the user: it does not exist,
 * belongs to another user, or is a group. The same answer in each case
 * (D-143).
 */
export function unknownDefaultCategory(): UnprocessableEntityException {
  return unprocessable(
    'defaultCategoryId: no category of the user has this id',
    PayeeErrorCode.UNKNOWN_DEFAULT_CATEGORY,
  );
}

/**
 * The target of a merge is not a payee of the user: it does not exist, or
 * belongs to another user. The same answer in each case (D-143).
 */
export function unknownMergeTarget(): UnprocessableEntityException {
  return unprocessable(
    'targetPayeeId: no payee of the user has this id',
    PayeeErrorCode.UNKNOWN_MERGE_TARGET,
  );
}

/** The target of a merge is the payee being merged (D-91). */
export function mergeTargetIsSelf(): UnprocessableEntityException {
  return unprocessable(
    'targetPayeeId: the target is the payee being merged',
    PayeeErrorCode.MERGE_TARGET_IS_SELF,
  );
}
