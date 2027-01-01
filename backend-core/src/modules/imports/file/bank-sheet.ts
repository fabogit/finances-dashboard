import { normalizeCell } from '../../import-templates/file-header.js';

/** What a bank file is, told by its content and never by its name. */
export const BankSheetType = {
  CSV: 'CSV',
  XLSX: 'XLSX',
} as const;

export type BankSheetType = (typeof BankSheetType)[keyof typeof BankSheetType];

/** What a cell holds. A csv has only texts and empty cells. */
export const CellType = {
  EMPTY: 'EMPTY',
  TEXT: 'TEXT',
  NUMBER: 'NUMBER',
  DATE: 'DATE',
  UNREADABLE: 'UNREADABLE',
} as const;

export type CellType = (typeof CellType)[keyof typeof CellType];

export type BankCell =
  | { type: typeof CellType.EMPTY }
  /** Never empty, without the spaces around it and in NFC (normalizeCell). */
  | { type: typeof CellType.TEXT; text: string }
  | { type: typeof CellType.NUMBER; value: number }
  /** A date or a time of Excel, to be read with the UTC getters only (DM-1). */
  | { type: typeof CellType.DATE; value: Date }
  /** A formula with no saved result, an error of Excel, a broken text. */
  | { type: typeof CellType.UNREADABLE; text: string };

export interface BankSheetRow {
  /**
   * The number the user sees when opening the file: the row of Excel, or the
   * line of the csv where the row starts, from 1.
   */
  line: number;
  /** As many as the file writes; none in an empty row. */
  cells: readonly BankCell[];
  /** Whether a text follows a closed quote, so that where the cells end is a guess. */
  isQuoteMisplaced: boolean;
}

/** The rows of a bank file, before a template gives them a meaning. */
export interface BankSheet {
  type: BankSheetType;
  /** In the order of the file, with the empty rows but those at the end of an xlsx. */
  rows: readonly BankSheetRow[];
  /** Whether another sheet, which is not read, has data too. */
  hasMoreSheets: boolean;
}

/** The cell of a position that a row does not write. */
export const EMPTY_CELL: BankCell = { type: CellType.EMPTY };

/** What stands in `cells` for a character that a text cannot have. */
const REPLACEMENT = '\ufffd';

/**
 * What a text cannot have: a NUL or half of a character, which can come from
 * an xlsx (`_x0000_`) and which PostgreSQL refuses, and more than 30 accents
 * on one letter. Unicode takes 30 as the most of a real text (UAX #15,
 * Stream-Safe Text), and the time to put them in order grows with the square
 * of their number: 13 seconds for a file of 0.3 MB.
 */
const NOT_STORABLE = /\p{Surrogate}|\p{M}{31,}/gu;
const NUL = '\u0000';

/**
 * The cell of a text of the file, whose line breaks are all `\n`: a csv has
 * `\r\n` where an xlsx has `\n`, and the same row must have the same hash.
 */
export function textCell(raw: string): BankCell {
  const lines = raw.replace(/\r\n?/g, '\n');
  const storable = lines
    .replace(NOT_STORABLE, REPLACEMENT)
    .replaceAll(NUL, REPLACEMENT);
  const text = normalizeCell(storable);
  if (text === '') return EMPTY_CELL;
  return {
    type: storable === lines ? CellType.TEXT : CellType.UNREADABLE,
    text,
  };
}

/** Before this day a date of Excel is only a time, which has 1899-12-31. */
const FIRST_DAY_OF_EXCEL = Date.UTC(1900, 0, 1);

/** Whether a cell of Excel has a time and no day. */
export function isTimeOnly(value: Date): boolean {
  return value.getTime() < FIRST_DAY_OF_EXCEL;
}

const MIDNIGHT = '00:00:00';

/** A date of Excel as text: the day, the time, or both, as the cell has them. */
function dateText(value: Date): string {
  const [day, time] = value.toISOString().slice(0, 19).split('T');
  if (isTimeOnly(value)) return time;
  return time === MIDNIGHT ? day : `${day} ${time}`;
}

/** A cell as text, to be shown, or read as a text of the bank. */
export function cellText(cell: BankCell): string {
  switch (cell.type) {
    case CellType.EMPTY:
      return '';
    case CellType.TEXT:
    case CellType.UNREADABLE:
      return cell.text;
    case CellType.NUMBER:
      return String(cell.value);
    case CellType.DATE:
      return dateText(cell.value);
  }
}
