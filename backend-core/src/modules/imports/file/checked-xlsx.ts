import { calendarDateSchema } from '../../../common/calendar-date.js';
import { tooManyCells, unreadableXlsx } from './bank-file.errors.js';
import { MAX_FILE_CELLS } from './bank-file.limits.js';
import { archiveOf, xmlPartsOf } from './xlsx-archive.js';
import { attributesOf, readXml, type XmlHandler } from './xlsx-xml.js';

/** An xlsx that hucre can read, and what hucre does not say of it. */
export interface CheckedXlsx {
  /** Only the parts that were checked, written again by us. */
  archive: Uint8Array;
  /** The sheets that have a value, a text or a formula. */
  sheetsWithData: number;
  /** Whether its dates count from 1904, as in the old files of a Mac. */
  is1904: boolean;
}

/** The elements of a workbook that are checked, without their prefix. */
const Element = {
  WORKBOOK_SETTINGS: 'workbookPr',
  NUMBER_FORMAT: 'numFmt',
  SHARED_TEXT: 'si',
  ROWS: 'sheetData',
  ROW: 'row',
  CELL: 'c',
  VALUE: 'v',
  FORMULA: 'f',
  INLINE_TEXT: 'is',
  RUN: 'r',
  TEXT: 't',
  PRONUNCIATION: 'rPh',
} as const;

/**
 * Where each element of the rows can be. hucre reads them by their name
 * wherever they are, and keeps the last one, or joins them.
 */
const PARENTS: ReadonlyMap<string, readonly string[]> = new Map([
  [Element.ROWS, []],
  [Element.ROW, [Element.ROWS]],
  [Element.CELL, [Element.ROW]],
  [Element.VALUE, [Element.CELL]],
  [Element.FORMULA, [Element.CELL]],
  [Element.INLINE_TEXT, [Element.CELL]],
  [Element.RUN, [Element.INLINE_TEXT]],
  [Element.TEXT, [Element.INLINE_TEXT, Element.RUN]],
  // How a text is read aloud: hucre would join it to the text.
  [Element.PRONUNCIATION, []],
]);

/** The elements that hold only a text. */
const TEXT_ONLY: ReadonlySet<string | undefined> = new Set([
  Element.VALUE,
  Element.FORMULA,
  Element.TEXT,
]);

/** The types of a cell. hucre takes any other one for a number. */
const CellKind = {
  NUMBER: 'n',
  SHARED_TEXT: 's',
  FORMULA_TEXT: 'str',
  INLINE_TEXT: 'inlineStr',
  BOOLEAN: 'b',
  DATE: 'd',
  ERROR: 'e',
} as const;

type CellKind = (typeof CellKind)[keyof typeof CellKind];

const CELL_KINDS: ReadonlySet<string> = new Set(Object.values(CellKind));

const isCellKind = (type: string): type is CellKind => CELL_KINDS.has(type);

/**
 * The longest format of a number, with its other attributes. Excel keeps 255
 * characters, and some take more in XML (`&quot;`). hucre reads it again at
 * every cell: with 2,000 characters and MAX_FILE_CELLS it took 9 seconds.
 */
const MAX_NUMBER_FORMAT_LENGTH = 500;

const ROW_NUMBER = /^\d+$/;
const REFERENCE = /^([A-Z]{1,3})\d+$/;
const LETTERS = 26;
const LETTER_BEFORE_A = 64;

/** A number as an xlsx writes it (xsd:double). */
const NUMBER = /^\s*[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?\s*$/;
const INDEX = /^\d+$/;
const BOOLEAN = /^(?:0|1|true|false)$/;

/** A date as an xlsx can write it, and what follows the day. */
const DATE = /^\s*(\d{4}-\d{2}-\d{2})(.*)$/s;
const OFFSET = /[-+]\d{2}:?\d{2}\s*$/;

/**
 * Checks an xlsx and writes it again for hucre. Throws a BankFileError when it
 * is damaged, over a limit, or written so that hucre would read another
 * content than the one it has, or only a part of it.
 */
export function checkedXlsx(bytes: Uint8Array): CheckedXlsx {
  const parts = xmlPartsOf(bytes);
  const checks = parts.map(({ content }) => {
    const check = new PartCheck();
    readXml(content, check);
    return check;
  });
  const sharedTexts = checks.reduce((sum, part) => sum + part.sharedTexts, 0);
  if (checks.some(({ lastSharedText }) => lastSharedText >= sharedTexts)) {
    throw unreadableXlsx();
  }
  return {
    archive: archiveOf(parts),
    sheetsWithData: checks.filter(({ hasData }) => hasData).length,
    is1904: checks.some(({ is1904 }) => is1904),
  };
}

/** What a part says, and the rules of a sheet when it is one. */
class PartCheck implements XmlHandler {
  hasData = false;
  is1904 = false;
  /** How many shared texts the part has. */
  sharedTexts = 0;
  /** The highest number, from 0, of a shared text that a cell names; −1 for none. */
  lastSharedText = -1;
  private isInRows = false;
  private cellCount = 0;
  /** The column of the last cell of the row, from 1. */
  private column = 0;
  private cellKind: CellKind = CellKind.NUMBER;
  private value = '';
  /** The elements that the cell has had, with a text in runs or not. */
  private readonly cellElements = new Set<string>();

  onOpen(name: string, attributes: string, path: readonly string[]): void {
    if (this.isInRows) {
      this.onOpenInRows(name, attributes, path);
      return;
    }
    switch (name) {
      case Element.ROWS:
        this.isInRows = true;
        break;
      case Element.SHARED_TEXT:
        this.sharedTexts += 1;
        break;
      case Element.NUMBER_FORMAT:
        // One character for each byte, and Excel counts the characters.
        if (
          Buffer.from(attributes, 'latin1').toString().length >
          MAX_NUMBER_FORMAT_LENGTH
        ) {
          throw unreadableXlsx();
        }
        break;
      case Element.WORKBOOK_SETTINGS: {
        // Excel writes another one, without this, among its extensions.
        const date1904 = attributesOf(attributes).get('date1904');
        this.is1904 ||= date1904 === '1' || date1904 === 'true';
        break;
      }
    }
  }

  onText(text: string, path: readonly string[]): void {
    if (!this.isInRows) return;
    const element = path.at(-1);
    if (element === Element.VALUE) this.value += text;
    if (element === Element.VALUE || element === Element.TEXT) {
      this.hasData ||= /\S/.test(text);
    }
  }

  onClose(name: string): void {
    if (!this.isInRows) return;
    if (name === Element.ROWS) this.isInRows = false;
    else if (name === Element.CELL) this.checkValue();
  }

  private onOpenInRows(
    name: string,
    attributes: string,
    path: readonly string[],
  ): void {
    const parent = path.at(-1) ?? '';
    const parents = PARENTS.get(name);
    if (TEXT_ONLY.has(parent) || (parents && !parents.includes(parent))) {
      throw unreadableXlsx();
    }
    switch (name) {
      case Element.ROW: {
        const number = attributesOf(attributes).get('r');
        if (number !== undefined && !ROW_NUMBER.test(number)) {
          throw unreadableXlsx();
        }
        this.column = 0;
        break;
      }
      case Element.CELL:
        this.openCell(attributesOf(attributes));
        break;
      case Element.FORMULA:
        this.hasData = true;
        this.addOnce(name);
        break;
      case Element.VALUE:
        if (this.cellKind === CellKind.INLINE_TEXT) throw unreadableXlsx();
        this.addOnce(name);
        break;
      case Element.INLINE_TEXT:
        if (this.cellKind !== CellKind.INLINE_TEXT) throw unreadableXlsx();
        this.addOnce(name);
        break;
      case Element.TEXT:
        // A text is whole or in runs: of both, hucre keeps the runs.
        if (parent === Element.INLINE_TEXT) this.addOnce(name);
        break;
      case Element.RUN:
        this.cellElements.add(name);
        break;
    }
    if (
      this.cellElements.has(Element.TEXT) &&
      this.cellElements.has(Element.RUN)
    ) {
      throw unreadableXlsx();
    }
  }

  private addOnce(element: string): void {
    if (this.cellElements.has(element)) throw unreadableXlsx();
    this.cellElements.add(element);
  }

  /**
   * Counts a cell with those that the row skips before it: hucre makes a place
   * for each, also in a row that has no value and that it does not give.
   */
  private openCell(attributes: ReadonlyMap<string, string>): void {
    const reference = attributes.get('r');
    const column =
      reference === undefined ? this.column + 1 : columnOf(reference);
    if (column <= this.column) throw unreadableXlsx();
    this.cellCount += column - this.column;
    if (this.cellCount > MAX_FILE_CELLS) throw tooManyCells();
    this.column = column;
    const type = attributes.get('t') ?? CellKind.NUMBER;
    if (!isCellKind(type)) throw unreadableXlsx();
    this.cellKind = type;
    this.value = '';
    this.cellElements.clear();
  }

  /** Refuses a value that is not of its type, and that JavaScript reads anyway: 0 for a space. */
  private checkValue(): void {
    const { value } = this;
    if (value !== '' && !this.isValueOfItsKind(value)) throw unreadableXlsx();
  }

  private isValueOfItsKind(value: string): boolean {
    switch (this.cellKind) {
      case CellKind.NUMBER:
        // Any other text stays a text, and is an error of its row.
        return (
          NUMBER.test(value) ||
          (!value.includes('&') && Number.isNaN(Number(value)))
        );
      case CellKind.SHARED_TEXT:
        this.lastSharedText = Math.max(this.lastSharedText, Number(value));
        return INDEX.test(value);
      case CellKind.BOOLEAN:
        return BOOLEAN.test(value);
      case CellKind.DATE: {
        const [, day, rest] = DATE.exec(value) ?? [];
        return (
          !value.includes('&') &&
          (day === undefined ||
            (calendarDateSchema.safeParse(day).success && !OFFSET.test(rest)))
        );
      }
      case CellKind.FORMULA_TEXT:
      case CellKind.INLINE_TEXT:
      case CellKind.ERROR:
        return true;
    }
  }
}

/** The number of the column of a cell, from 1: 28 for `AB7`. */
function columnOf(reference: string): number {
  const letters = REFERENCE.exec(reference)?.[1];
  if (letters === undefined) throw unreadableXlsx();
  return letters
    .split('')
    .reduce(
      (column, letter) =>
        column * LETTERS + letter.charCodeAt(0) - LETTER_BEFORE_A,
      0,
    );
}
