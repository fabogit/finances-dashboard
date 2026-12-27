import type {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  CategoryErrorCode,
  ImportTemplateErrorCode,
} from '../../common/api-error-codes.js';
import {
  conflict,
  notFound,
  unprocessable,
} from '../../common/api-exceptions.js';
import { ResourceBusyException } from '../../common/resource-busy.js';
import type { LayoutProblem } from './template-layout.js';

/*
 * Errors of the import templates module. The repository throws domain errors,
 * which know nothing of HTTP; the service turns them into HTTP exceptions
 * whose `error` is a stable code (D-140). The global filter logs the message of
 * a 4xx, so no message holds a text of the user or of a bank.
 */

/** Another template of the user has the same name key (D-79, D-110). */
export class TemplateNameTakenError extends Error {
  constructor() {
    super('An import template with this name already exists');
    this.name = 'TemplateNameTakenError';
  }
}

/** The repository found no template of the user with the id. */
export class TemplateMissingError extends Error {
  constructor() {
    super('Import template not found');
    this.name = 'TemplateMissingError';
  }
}

/** A mapping names a category that the user does not have. */
export class MappedCategoryMissingError extends Error {
  /** `index`: the place of the mapping in the list. */
  constructor(readonly index: number) {
    super('Category of a mapping not found');
    this.name = 'MappedCategoryMissingError';
  }
}

/**
 * A write gave up and wrote nothing: another write held a row it needed past
 * ROW_LOCK_TIMEOUT_MS, its transaction could not start or finish in time, the
 * database aborted it to break a deadlock (src/common/row-lock.ts), or
 * accounts kept choosing the template while it was being deleted.
 */
export class TemplateBusyError extends Error {
  constructor() {
    super('The import template is busy with another write');
    this.name = 'TemplateBusyError';
  }
}

/** 503 with `Retry-After`: the same request can be sent again (D-140). */
export function templateBusy(): ResourceBusyException {
  return new ResourceBusyException(
    'The import template is busy with another write: retry',
    ImportTemplateErrorCode.IMPORT_TEMPLATE_BUSY,
  );
}

/** A template name is unique per user, ignoring case and surrounding spaces (D-79). */
export function templateNameTaken(): ConflictException {
  return conflict(
    'name: an import template with this name already exists',
    ImportTemplateErrorCode.IMPORT_TEMPLATE_NAME_TAKEN,
  );
}

/**
 * The template of the path does not exist, or belongs to another user: the
 * same answer for both (D-48, D-130).
 */
export function templateNotFound(): NotFoundException {
  return notFound(
    'Import template not found',
    ImportTemplateErrorCode.IMPORT_TEMPLATE_NOT_FOUND,
  );
}

/**
 * The change does not agree with what the template already has: valid on its
 * own, it would leave a template that cannot work (D-140).
 */
export function templateInconsistent(
  problems: LayoutProblem[],
): UnprocessableEntityException {
  return unprocessable(
    problems
      .map(({ path, message }) => `${path.join('.')}: ${message}`)
      .join('; '),
    ImportTemplateErrorCode.IMPORT_TEMPLATE_INCONSISTENT,
  );
}

/**
 * The category of a mapping is not a category of the user: it does not exist,
 * belongs to another user, or is a group. The same answer in each case
 * (D-143).
 */
export function unknownMappedCategory(
  index: number,
): UnprocessableEntityException {
  return unprocessable(
    `categoryMappings.${index}.categoryId: no category of the user has this id`,
    CategoryErrorCode.UNKNOWN_CATEGORY,
  );
}
