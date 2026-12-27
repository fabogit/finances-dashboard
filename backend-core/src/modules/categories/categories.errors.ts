import type {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { CategoryErrorCode } from '../../common/api-error-codes.js';
import {
  conflict,
  notFound,
  unprocessable,
} from '../../common/api-exceptions.js';
import { ResourceBusyException } from '../../common/resource-busy.js';
import type { DeletionRequestDto } from './dto/deletion-request.dto.js';
import type { UpdateCategoryDto } from './dto/update-category.dto.js';

/**
 * Errors of the categories module. The repository throws domain errors, which
 * know nothing of HTTP; the service turns them, and its own rule violations,
 * into HTTP exceptions whose `error` is a stable code the client can test,
 * passed through by the global exception filter (D-140).
 */

/** Another group of the user has the same name key (D-79, D-110). */
export class CategoryGroupNameTakenError extends Error {
  constructor() {
    super('A category group with this name already exists');
    this.name = 'CategoryGroupNameTakenError';
  }
}

/** The repository found no category of the user with the id. */
export class CategoryMissingError extends Error {
  constructor() {
    super('Category not found');
    this.name = 'CategoryMissingError';
  }
}

/** The repository found no group of the user with the id. */
export class CategoryGroupMissingError extends Error {
  constructor() {
    super('Category group not found');
    this.name = 'CategoryGroupMissingError';
  }
}

/**
 * A deletion, or a move of a category, gave up and wrote nothing: another
 * write held a row the deletion needed past ROW_LOCK_TIMEOUT_MS, its
 * transaction could not start or finish in time, or the database aborted the
 * write to break a deadlock (D-141; src/common/row-lock.ts).
 */
export class CategoryBusyError extends Error {
  constructor() {
    super('The category is busy with another write');
    this.name = 'CategoryBusyError';
  }
}

/** 503 with `Retry-After`: the same request can be sent again (D-140). */
export function categoryBusy(): ResourceBusyException {
  return new ResourceBusyException(
    'The category is busy with another write: retry',
    CategoryErrorCode.CATEGORY_BUSY,
  );
}

/** A group name is unique per user, ignoring case and surrounding spaces (D-79). */
export function categoryGroupNameTaken(): ConflictException {
  return conflict(
    'name: a category group with this name already exists',
    CategoryErrorCode.CATEGORY_GROUP_NAME_TAKEN,
  );
}

/** Another category of the group has the same name key (D-75, D-110). */
export class CategoryNameTakenError extends Error {
  constructor() {
    super('The group already has a category with this name');
    this.name = 'CategoryNameTakenError';
  }
}

/** A category name is unique within its group, ignoring case (D-75). */
export function categoryNameTaken(): ConflictException {
  return conflict(
    'name: the group already has a category with this name',
    CategoryErrorCode.CATEGORY_NAME_TAKEN,
  );
}

/**
 * The `groupId` of the body is not a group of the user: it does not exist,
 * belongs to another user, or is a category (CAT-2). The same answer in each
 * case (D-48).
 */
export function unknownGroup(): UnprocessableEntityException {
  return unprocessable(
    'groupId: no category group of the user has this id',
    CategoryErrorCode.UNKNOWN_GROUP,
  );
}

/** The 50/30/20 split classifies spending, not income (D-142). */
export function expenseTypeOnIncome(): UnprocessableEntityException {
  return unprocessable(
    'expenseType: only a category of a spending group has a 50/30/20 classification',
    CategoryErrorCode.EXPENSE_TYPE_ON_INCOME,
  );
}

/**
 * The group of the path does not exist, or belongs to another user: the same
 * answer for both, so it tells nothing about other users' rows (D-48, D-130).
 */
export function categoryGroupNotFound(): NotFoundException {
  return notFound(
    'Category group not found',
    CategoryErrorCode.CATEGORY_GROUP_NOT_FOUND,
  );
}

/** The category of the path does not exist, or belongs to another user (D-48). */
export function categoryNotFound(): NotFoundException {
  return notFound('Category not found', CategoryErrorCode.CATEGORY_NOT_FOUND);
}

/** The fields of a body that can ask to cross the income/spending line. */
export const CrossingField = {
  GROUP: 'groupId',
  TARGET: 'targetCategoryId',
} as const satisfies Record<
  string,
  keyof UpdateCategoryDto | keyof DeletionRequestDto
>;

/**
 * A category never crosses the income/spending line: past income would
 * become spending (D-74, CAT-13). `field` names the value that would cross
 * it: the group of a move, or the target of a deletion.
 */
export function incomeSpendingMismatch(
  field: (typeof CrossingField)[keyof typeof CrossingField],
): UnprocessableEntityException {
  const what =
    field === CrossingField.GROUP
      ? 'a category never moves between an income group and a spending group'
      : 'a deletion never moves the contents of a category across the income/spending line';
  return unprocessable(
    `${field}: ${what} (D-74)`,
    CategoryErrorCode.INCOME_SPENDING_MISMATCH,
  );
}

/**
 * The target of a deletion is not a category of the user: it does not exist,
 * belongs to another user, or is a group (D-27). The same answer in each case
 * (D-48).
 */
export function unknownDeletionTarget(): UnprocessableEntityException {
  return unprocessable(
    'targetCategoryId: no category of the user has this id',
    CategoryErrorCode.UNKNOWN_DELETION_TARGET,
  );
}

/** The target of a deletion is the category being deleted (D-29). */
export function deletionTargetIsSelf(): UnprocessableEntityException {
  return unprocessable(
    'targetCategoryId: the target is the category being deleted',
    CategoryErrorCode.DELETION_TARGET_IS_SELF,
  );
}

/** The target of a group deletion is one of the categories it deletes (D-77). */
export function deletionTargetInGroup(): UnprocessableEntityException {
  return unprocessable(
    'targetCategoryId: the target is in the group being deleted',
    CategoryErrorCode.DELETION_TARGET_IN_GROUP,
  );
}
