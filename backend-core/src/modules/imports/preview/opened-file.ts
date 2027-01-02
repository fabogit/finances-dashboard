import { BankFileErrorCode } from '../../../common/api-error-codes.js';
import { BankFileError, delimiterMissing } from '../file/bank-file.errors.js';
import { HEADER_SEARCH_ROWS } from '../file/bank-file.limits.js';
import {
  type BankSheet,
  type BankSheetRow,
  BankSheetType,
} from '../file/bank-sheet.js';
import { csvRows } from '../file/csv-reader.js';
import { readBankFile } from '../file/read-bank-file.js';

/** An uploaded file whose type is known, and not yet who reads its columns. */
export interface OpenedFile {
  type: BankSheetType;
  /** Whether another sheet, which is not read, has data too. */
  hasMoreSheets: boolean;
  /** The whole file; the delimiter counts only for a csv. */
  read(delimiter: string | null): Promise<BankSheet>;
  /**
   * The first HEADER_SEARCH_ROWS rows, where a header row can be. Throws a
   * BankFileError when the delimiter cannot read them; a csv needs one.
   */
  firstRows(delimiter: string | null): BankSheet;
}

/**
 * Opens a bank file before its template is known. An xlsx is read here, once,
 * because it is the slow part; a csv is only checked, because its rows depend
 * on the delimiter. Throws a BankFileError for a file that no template reads.
 *
 * Nothing here waits for anything outside the process, so a file is opened,
 * read and mapped before another request runs: two files are never read
 * together (D-172).
 */
export async function openBankFile(bytes: Uint8Array): Promise<OpenedFile> {
  try {
    const sheet = await readBankFile(bytes, null);
    const first = { ...sheet, rows: sheet.rows.slice(0, HEADER_SEARCH_ROWS) };
    return {
      type: sheet.type,
      hasMoreSheets: sheet.hasMoreSheets,
      read: () => Promise.resolve(sheet),
      firstRows: () => first,
    };
  } catch (error) {
    // A csv that is fine so far: only its delimiter is missing.
    if (!hasCode(error, BankFileErrorCode.DELIMITER_MISSING)) throw error;
  }
  const text = new TextDecoder().decode(bytes);
  return {
    type: BankSheetType.CSV,
    hasMoreSheets: false,
    read: (delimiter) => readBankFile(bytes, delimiter),
    firstRows: (delimiter) => {
      if (delimiter === null) throw delimiterMissing();
      return {
        type: BankSheetType.CSV,
        rows: firstRowsOf(text, delimiter),
        hasMoreSheets: false,
      };
    },
  };
}

/** Stops at HEADER_SEARCH_ROWS: what is wrong after them is not seen here. */
function firstRowsOf(text: string, delimiter: string): BankSheetRow[] {
  const rows: BankSheetRow[] = [];
  for (const row of csvRows(text, delimiter)) {
    rows.push(row);
    if (rows.length === HEADER_SEARCH_ROWS) break;
  }
  return rows;
}

const hasCode = (error: unknown, code: BankFileErrorCode): boolean =>
  error instanceof BankFileError && error.code === code;
