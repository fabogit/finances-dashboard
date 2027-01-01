import type { ImportField } from '../../import-templates/import-columns.js';
import {
  HEADER_SEARCH_ROWS,
  MAX_DECOMPRESSED_BYTES,
  MAX_FILE_CELLS,
  MAX_FILE_ROWS,
} from './bank-file.limits.js';

/** Why a whole file is refused. No row of it is read. */
export const BankFileErrorCode = {
  EMPTY_FILE: 'EMPTY_FILE',
  NOT_XLSX_NOR_UTF8: 'NOT_XLSX_NOR_UTF8',
  OLD_OR_PROTECTED_EXCEL: 'OLD_OR_PROTECTED_EXCEL',
  UNREADABLE_XLSX: 'UNREADABLE_XLSX',
  FILE_TOO_LARGE_INSIDE: 'FILE_TOO_LARGE_INSIDE',
  TOO_MANY_ROWS: 'TOO_MANY_ROWS',
  TOO_MANY_CELLS: 'TOO_MANY_CELLS',
  QUOTE_NOT_CLOSED: 'QUOTE_NOT_CLOSED',
  DELIMITER_MISSING: 'DELIMITER_MISSING',
  COLUMNS_NOT_FOUND: 'COLUMNS_NOT_FOUND',
  COLUMN_REPEATED: 'COLUMN_REPEATED',
  COLUMN_OUT_OF_RANGE: 'COLUMN_OUT_OF_RANGE',
} as const;

export type BankFileErrorCode =
  (typeof BankFileErrorCode)[keyof typeof BankFileErrorCode];

/** The name, in an error, of the column that the filter of a template reads. */
export const FILTER_COLUMN = 'filter';

/** A column that a template names: by its field, never by the text of the bank. */
export type TemplateColumn = ImportField | typeof FILTER_COLUMN;

/** Where the problem is, for the errors that have a place. */
export interface BankFileErrorPlace {
  /** The columns of the template that the error is about. */
  columns?: readonly TemplateColumn[];
  /** The line of the csv, from 1. */
  line?: number;
}

/**
 * A file that cannot be read, or not with this template. The message reaches
 * the log, and the lines above the header row have the name and the account
 * number of the user: it names the columns of the template by their field and
 * holds no text of the file or of the template.
 */
export class BankFileError extends Error {
  override readonly name = 'BankFileError';
  readonly columns: readonly TemplateColumn[];
  readonly line: number | null;

  constructor(
    readonly code: BankFileErrorCode,
    message: string,
    { columns = [], line }: BankFileErrorPlace = {},
  ) {
    super(message);
    this.columns = columns;
    this.line = line ?? null;
  }
}

const listOf = (columns: readonly TemplateColumn[]): string =>
  columns.join(', ');

/** The file has no byte, or only the mark of its encoding. */
export const emptyFile = (): BankFileError =>
  new BankFileError(BankFileErrorCode.EMPTY_FILE, 'The file is empty');

/** A PDF, an image, or a csv in an encoding that would have to be guessed. */
export const notXlsxNorUtf8 = (): BankFileError =>
  new BankFileError(
    BankFileErrorCode.NOT_XLSX_NOR_UTF8,
    'The file is neither an xlsx nor a csv in UTF-8',
  );

/** The container of an .xls, which an xlsx with a password uses too. */
export const oldOrProtectedExcel = (): BankFileError =>
  new BankFileError(
    BankFileErrorCode.OLD_OR_PROTECTED_EXCEL,
    'An old Excel file (.xls) or one with a password: save it as xlsx, without a password',
  );

/** Any failure of the archive or of its XML: the library's own is not passed on. */
export const unreadableXlsx = (): BankFileError =>
  new BankFileError(
    BankFileErrorCode.UNREADABLE_XLSX,
    'The xlsx is damaged, incomplete or not a workbook',
  );

/** Over MAX_DECOMPRESSED_BYTES. */
export const fileTooLargeInside = (): BankFileError =>
  new BankFileError(
    BankFileErrorCode.FILE_TOO_LARGE_INSIDE,
    `The content of the xlsx is over ${MAX_DECOMPRESSED_BYTES / 1024 / 1024} MiB once decompressed`,
  );

/** Over MAX_FILE_ROWS. */
export const tooManyRows = (): BankFileError =>
  new BankFileError(
    BankFileErrorCode.TOO_MANY_ROWS,
    `The file has more than ${MAX_FILE_ROWS} rows, the empty ones included`,
  );

/** Over MAX_FILE_CELLS. */
export const tooManyCells = (): BankFileError =>
  new BankFileError(
    BankFileErrorCode.TOO_MANY_CELLS,
    `The file has more than ${MAX_FILE_CELLS} cells`,
  );

/** The rest of the file is inside the quote, so no row after it is known. */
export const quoteNotClosed = (line: number): BankFileError =>
  new BankFileError(
    BankFileErrorCode.QUOTE_NOT_CLOSED,
    `A quote opened at line ${line} is never closed`,
    { line },
  );

/** A template made for an xlsx, used on a csv. */
export const delimiterMissing = (): BankFileError =>
  new BankFileError(
    BankFileErrorCode.DELIMITER_MISSING,
    'The template has no delimiter, which a csv needs',
  );

/** No row has every column that the template names. */
export const columnsNotFound = (
  columns: readonly TemplateColumn[],
  isXlsx: boolean,
): BankFileError =>
  new BankFileError(
    BankFileErrorCode.COLUMNS_NOT_FOUND,
    `No header row in the first ${HEADER_SEARCH_ROWS} rows${isXlsx ? ' of the first sheet, even if it is hidden' : ''}: the columns missing are those of ${listOf(columns)}`,
    { columns },
  );

/** Two columns with one name: which one the template means is not known. */
export const columnRepeated = (
  columns: readonly TemplateColumn[],
): BankFileError =>
  new BankFileError(
    BankFileErrorCode.COLUMN_REPEATED,
    `More than one column of the header row has the name of the column of ${listOf(columns)}`,
    { columns },
  );

/** A position that a csv without a header row does not have. */
export const columnOutOfRange = (
  columns: readonly TemplateColumn[],
  width: number,
): BankFileError =>
  new BankFileError(
    BankFileErrorCode.COLUMN_OUT_OF_RANGE,
    `The file has ${width} columns: the template looks further right for ${listOf(columns)}`,
    { columns },
  );
