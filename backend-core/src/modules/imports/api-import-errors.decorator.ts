import { HttpStatus } from '@nestjs/common';
import {
  AccountErrorCode,
  BankFileErrorCode,
  CategoryErrorCode,
  ImportErrorCode,
} from '../../common/api-error-codes.js';
import { apiErrorsOf } from '../../common/decorators/api-errors.decorator.js';
import {
  IMPORT_MAX_ROWS_PLACEHOLDER,
  IMPORT_MAX_TEXT_PLACEHOLDER,
} from './preview/import-limits.js';

/** What the import routes answer: their codes, those of a file, and the ones they borrow. */
type ImportsRouteCode =
  | ImportErrorCode
  | BankFileErrorCode
  | typeof AccountErrorCode.ACCOUNT_CLOSED
  | typeof AccountErrorCode.UNKNOWN_ACCOUNT
  | typeof CategoryErrorCode.UNKNOWN_CATEGORY;

/** A refusal of the file or of what the form says of it. */
const unprocessable = (description: string) => ({
  status: HttpStatus.UNPROCESSABLE_ENTITY,
  description,
});

/** The error codes of the import routes, with their status and what they mean. */
const IMPORT_ERRORS = {
  [AccountErrorCode.ACCOUNT_CLOSED]: {
    status: HttpStatus.CONFLICT,
    description:
      'The account is closed: none of the rows could be saved (D-115)',
  },
  [AccountErrorCode.UNKNOWN_ACCOUNT]: unprocessable(
    'accountId names no account of the user; the same answer for an account of another user (D-143)',
  ),
  [ImportErrorCode.UNKNOWN_IMPORT_TEMPLATE]: unprocessable(
    'importTemplateId names no import template of the user; the same answer for one of another user',
  ),
  [CategoryErrorCode.UNKNOWN_CATEGORY]: unprocessable(
    'A category of mapping names no category of the user; the same answer for a category of another user, or a group',
  ),
  [BankFileErrorCode.EMPTY_FILE]: unprocessable('The file has no content'),
  [BankFileErrorCode.NOT_XLSX_NOR_UTF8]: unprocessable(
    'The file is neither an xlsx nor a csv in UTF-8',
  ),
  [BankFileErrorCode.OLD_OR_PROTECTED_EXCEL]: unprocessable(
    'An .xls, or an xlsx with a password',
  ),
  [BankFileErrorCode.UNREADABLE_XLSX]: unprocessable(
    'The xlsx is damaged, incomplete or not a workbook',
  ),
  [BankFileErrorCode.FILE_TOO_LARGE_INSIDE]: unprocessable(
    'The content of the xlsx is over 10 MiB once decompressed',
  ),
  [BankFileErrorCode.TOO_MANY_ROWS]: unprocessable(
    `An import takes at most ${IMPORT_MAX_ROWS_PLACEHOLDER} rows, not counting the empty ones and those left out by the filter; a file has at most 10000 in all`,
  ),
  [BankFileErrorCode.TOO_MANY_CELLS]: unprocessable(
    'The file has more than 250000 cells',
  ),
  [ImportErrorCode.TOO_MUCH_TEXT]: unprocessable(
    `The values read from all the rows are over ${IMPORT_MAX_TEXT_PLACEHOLDER}: the user splits the file`,
  ),
  [BankFileErrorCode.QUOTE_NOT_CLOSED]: unprocessable(
    'A quote of the csv is never closed; the message has its line',
  ),
  [BankFileErrorCode.DELIMITER_MISSING]: unprocessable(
    'The file is a csv, and the template chosen or the mapping has no delimiter',
  ),
  [BankFileErrorCode.COLUMNS_NOT_FOUND]: unprocessable(
    'The file has no header row with the columns of the template chosen or of the mapping; the message has the fields',
  ),
  [BankFileErrorCode.COLUMN_REPEATED]: unprocessable(
    'The header row has a column of the template twice; the message has the fields',
  ),
  [BankFileErrorCode.COLUMN_OUT_OF_RANGE]: unprocessable(
    'The csv has fewer columns than a position of the template; the message has the fields',
  ),
  [ImportErrorCode.RULES_TOO_SLOW]: unprocessable(
    'The rules did not finish on the rows in 30 seconds: only regular expressions written to be slow, or very many on a long file, come to that',
  ),
} as const satisfies Record<ImportsRouteCode, unknown>;

/** Documents the errors of an import route, by their codes. */
export const ApiImportErrors = apiErrorsOf(IMPORT_ERRORS);
