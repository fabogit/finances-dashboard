import type { UnprocessableEntityException } from '@nestjs/common';
import {
  AccountErrorCode,
  BankFileErrorCode,
  CategoryErrorCode,
  ImportErrorCode,
} from '../../common/api-error-codes.js';
import { unprocessable } from '../../common/api-exceptions.js';
import type { BankFileError } from './file/bank-file.errors.js';
import { formatMib, type ImportLimits } from './preview/import-limits.js';

/*
 * Errors of the imports module, as HTTP exceptions with a stable code (D-140).
 * No message holds a text of the file: the lines above its header row have the
 * name and the account number of the user.
 */

/** The same answer for an account that does not exist and for one of another user (D-143). */
export const unknownAccount = (): UnprocessableEntityException =>
  unprocessable(
    'accountId: no account of the user has this id',
    AccountErrorCode.UNKNOWN_ACCOUNT,
  );

/** As unknownAccount, for the template of the request. */
export const unknownTemplate = (): UnprocessableEntityException =>
  unprocessable(
    'importTemplateId: no import template of the user has this id',
    ImportErrorCode.UNKNOWN_IMPORT_TEMPLATE,
  );

/** As unknownAccount, for the category at `index` of the mappings made by hand. */
export const unknownCategoryInMapping = (
  index: number,
): UnprocessableEntityException =>
  unprocessable(
    `mapping.categoryMappings.${index}.categoryId: no category of the user has this id`,
    CategoryErrorCode.UNKNOWN_CATEGORY,
  );

/** More rows than an import takes: the code of the reader, because the remedy is the same. */
export const tooManyRowsToImport = ({
  maxRows,
}: ImportLimits): UnprocessableEntityException =>
  unprocessable(
    `An import takes at most ${maxRows} rows: split the file`,
    BankFileErrorCode.TOO_MANY_ROWS,
  );

/** Rows within their number, with more text than the confirmation could send back. */
export const tooMuchText = ({
  maxOriginalBytes,
}: ImportLimits): UnprocessableEntityException =>
  unprocessable(
    `The values of the rows are over ${formatMib(maxOriginalBytes)}: split the file`,
    ImportErrorCode.TOO_MUCH_TEXT,
  );

/** The rules went past RULES_MAX_MS: only expressions written to be slow come to that. */
export const rulesTooSlow = (seconds: number): UnprocessableEntityException =>
  unprocessable(
    `The rules did not finish on this file in ${seconds} seconds: simplify the regular expressions, or split the file`,
    ImportErrorCode.RULES_TOO_SLOW,
  );

/**
 * The answer to a file that the reader refuses, whose message names only
 * fields and limits. One with too many rows also says how many an import takes,
 * or the user would split the file into parts that are refused again.
 */
export const unreadableFile = (
  error: BankFileError,
  limits: ImportLimits,
): UnprocessableEntityException =>
  error.code === BankFileErrorCode.TOO_MANY_ROWS
    ? unprocessable(
        `${error.message}, and an import takes at most ${limits.maxRows}: split the file, or remove its empty rows`,
        error.code,
      )
    : unprocessable(error.message, error.code);
