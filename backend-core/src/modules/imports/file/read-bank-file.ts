import {
  delimiterMissing,
  emptyFile,
  notXlsxNorUtf8,
  oldOrProtectedExcel,
} from './bank-file.errors.js';
import { type BankSheet, BankSheetType } from './bank-sheet.js';
import { csvRows } from './csv-reader.js';
import { readXlsxSheet } from './xlsx-reader.js';

/** The first bytes of a zip, `PK\x03\x04`. All four: a csv can start with "PK". */
const ZIP_START = [0x50, 0x4b, 0x03, 0x04];

/** The first bytes of the container of an .xls and of an xlsx with a password. */
const OLE2_START = [0xd0, 0xcf, 0x11, 0xe0];

/** PostgreSQL refuses it, and in a text file it means UTF-16 or no text at all. */
const NUL = '\u0000';

const hasStart = (bytes: Uint8Array, start: readonly number[]): boolean =>
  start.every((byte, i) => bytes[i] === byte);

/**
 * Reads the first sheet of an xlsx, or a csv in UTF-8, without giving its
 * columns a meaning: mapBankSheet does that with a template. Throws a
 * BankFileError when the file cannot be read whole.
 *
 * @param delimiter that of the template; null for none, which only a csv needs.
 */
export async function readBankFile(
  bytes: Uint8Array,
  delimiter: string | null,
): Promise<BankSheet> {
  if (hasStart(bytes, ZIP_START)) return readXlsxSheet(bytes);
  if (hasStart(bytes, OLE2_START)) throw oldOrProtectedExcel();
  const text = decodeUtf8(bytes);
  if (text === '') throw emptyFile();
  if (delimiter === null) throw delimiterMissing();
  return {
    type: BankSheetType.CSV,
    rows: [...csvRows(text, delimiter)],
    hasMoreSheets: false,
  };
}

/** The text without its BOM. A wrong byte is an error: a guess changes letters in silence. */
function decodeUtf8(bytes: Uint8Array): string {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw notXlsxNorUtf8();
  }
  if (text.includes(NUL)) throw notXlsxNorUtf8();
  return text;
}
