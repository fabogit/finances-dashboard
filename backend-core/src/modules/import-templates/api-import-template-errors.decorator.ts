import { HttpStatus } from '@nestjs/common';
import {
  CategoryErrorCode,
  ImportTemplateErrorCode,
} from '../../common/api-error-codes.js';
import { apiErrorsOf } from '../../common/decorators/api-errors.decorator.js';

/** What the import template routes answer: their codes, and the one they borrow. */
type ImportTemplatesRouteCode =
  | ImportTemplateErrorCode
  | typeof CategoryErrorCode.UNKNOWN_CATEGORY;

/** The error codes of the import template routes, with their status and what they mean. */
const IMPORT_TEMPLATE_ERRORS = {
  [ImportTemplateErrorCode.IMPORT_TEMPLATE_NOT_FOUND]: {
    status: HttpStatus.NOT_FOUND,
    description:
      'No import template of the user has this id; the same answer for a template of another user',
  },
  [ImportTemplateErrorCode.IMPORT_TEMPLATE_NAME_TAKEN]: {
    status: HttpStatus.CONFLICT,
    description:
      'Another import template has this name, ignoring case and surrounding spaces (D-79)',
  },
  [ImportTemplateErrorCode.IMPORT_TEMPLATE_INCONSISTENT]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'The change does not agree with what the template already has, such as a sign convention whose columns are missing; the message names each field to send with it',
  },
  [CategoryErrorCode.UNKNOWN_CATEGORY]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    description:
      'The categoryId of a mapping names no category of the user; the same answer for a category of another user, or a group (D-143)',
  },
  [ImportTemplateErrorCode.IMPORT_TEMPLATE_BUSY]: {
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description:
      'The write waited too long for rows that another write held, the database aborted it to break a deadlock with another, or an account chose the template twice while it was being deleted: nothing was written; send the same request again after Retry-After seconds (D-140)',
  },
} as const satisfies Record<ImportTemplatesRouteCode, unknown>;

/** Documents the errors of an import template route, by their codes. */
export const ApiImportTemplateErrors = apiErrorsOf(IMPORT_TEMPLATE_ERRORS);
