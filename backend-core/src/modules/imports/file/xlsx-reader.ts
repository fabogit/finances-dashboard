import { type StreamRow, streamXlsxRows } from 'hucre/xlsx';
import {
  fileTooLargeInside,
  tooManyRows,
  unreadableXlsx,
} from './bank-file.errors.js';
import { MAX_DECOMPRESSED_BYTES, MAX_FILE_ROWS } from './bank-file.limits.js';
import {
  type BankCell,
  type BankSheet,
  type BankSheetRow,
  BankSheetType,
  CellType,
  EMPTY_CELL,
  textCell,
} from './bank-sheet.js';
import { checkedXlsx } from './checked-xlsx.js';

/*
 * The xlsx files, behind an interface of ours: the only file that imports
 * hucre (D-168). Only its streaming reader: the other one opens every part of
 * the file, links and pictures included, and took 46 s and 1.1 GiB on a file
 * of 3 MiB. Known defects of 1.4.0, each with a test here:
 * - #716: a number whose currency format has a space and a D or a Y, as in
 *   `[$ USD]` and not in `[$ EUR]`, comes as a date, which is never an amount,
 *   so its row is an error;
 * - #720: with the part of the shared strings named in another case every text
 *   comes empty, so no header row is found, or no row has a description.
 */

/**
 * Reads the first sheet of an xlsx, in the order of its tabs, even if it is
 * hidden: the streaming reader does not say which ones are. The size that the
 * sheet declares does not count, only the rows it has.
 */
export async function readXlsxSheet(bytes: Uint8Array): Promise<BankSheet> {
  const { archive, sheetsWithData, is1904 } = checkedXlsx(bytes);
  const rows: BankSheetRow[] = [];
  let textLength = 0;
  for await (const row of streamedRows(archive)) {
    const cells = row.values.map((value, i) => {
      // One text of the file can be that of every cell.
      if (typeof value === 'string') textLength += value.length;
      if (textLength > MAX_DECOMPRESSED_BYTES) throw fileTooLargeInside();
      return cellOf(
        value instanceof Date && is1904 ? withDayZero(value) : value,
        row.types?.[i],
        row.formulaResultTypes?.[i] !== undefined,
      );
    });
    // Rows with only a format: they count as empty when others follow.
    if (cells.every(({ type }) => type === CellType.EMPTY)) continue;
    const line = row.index + 1;
    if (line > MAX_FILE_ROWS) throw tooManyRows();
    // Excel writes the rows in order: out of it, their numbers mean nothing.
    if (!(line > rows.length)) throw unreadableXlsx();
    while (rows.length < line - 1) rows.push(emptyRow(rows.length + 1));
    rows.push({ line, cells, isQuoteMisplaced: false });
  }
  return {
    type: BankSheetType.XLSX,
    rows,
    hasMoreSheets: sheetsWithData > (rows.length > 0 ? 1 : 0),
  };
}

/** The first day of the files that count from 1904, and that of the others. */
const DAY_ZERO_1904 = Date.UTC(1904, 0, 1);
const DAY_ZERO = Date.UTC(1899, 11, 31);
const DAY_MS = 24 * 60 * 60 * 1000;

/** In a file that counts from 1904, a time with no day has the day of the other files. */
function withDayZero(value: Date): Date {
  const time = value.getTime() - DAY_ZERO_1904;
  return time < DAY_MS ? new Date(DAY_ZERO + time) : value;
}

const emptyRow = (line: number): BankSheetRow => ({
  line,
  cells: [],
  isQuoteMisplaced: false,
});

/** The rows of hucre, whose errors have the names of the sheets and are not passed on. */
async function* streamedRows(
  bytes: Uint8Array,
): AsyncGenerator<StreamRow, void, undefined> {
  try {
    yield* streamXlsxRows(bytes, {
      sheet: 0,
      cellTypes: true,
    });
  } catch {
    throw unreadableXlsx();
  }
}

/** A cell of hucre as ours: a formula is worth its saved result. */
function cellOf(
  value: StreamRow['values'][number],
  type: NonNullable<StreamRow['types']>[number] | undefined,
  isErrorResult: boolean,
): BankCell {
  if (type === 'error' || isErrorResult) {
    return { type: CellType.UNREADABLE, text: String(value ?? '') };
  }
  if (value === null) {
    return type === 'formula'
      ? { type: CellType.UNREADABLE, text: '' }
      : EMPTY_CELL;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? { type: CellType.UNREADABLE, text: '' }
      : { type: CellType.DATE, value };
  }
  switch (typeof value) {
    case 'number':
      return Number.isFinite(value)
        ? { type: CellType.NUMBER, value }
        : { type: CellType.UNREADABLE, text: String(value) };
    case 'boolean':
      return textCell(String(value).toUpperCase());
    default:
      return textCell(String(value));
  }
}
