import {
  quoteNotClosed,
  tooManyCells,
  tooManyRows,
} from './bank-file.errors.js';
import { MAX_FILE_CELLS, MAX_FILE_ROWS } from './bank-file.limits.js';
import {
  type BankCell,
  type BankSheetRow,
  CellType,
  textCell,
} from './bank-sheet.js';

const QUOTE = '"';
const LINE_BREAK = /\r\n|\r|\n/g;

const lineBreaksIn = (text: string): number =>
  text.match(LINE_BREAK)?.length ?? 0;

/** A cell of a csv, and where the text goes on after it. */
interface CsvField {
  text: string;
  end: number;
  isQuoteMisplaced: boolean;
}

/**
 * Reads the rows of a csv one at a time, so that whoever needs only the first
 * ones stops there. The delimiter is the one of the template and is never
 * guessed. A row ends at `\n`, `\r\n` or `\r`; inside quotes a doubled quote
 * is a quote, and a line break is text. The limits of the file are checked
 * before each cell is kept.
 */
export function* csvRows(
  text: string,
  delimiter: string,
): Generator<BankSheetRow, void, undefined> {
  let position = 0;
  let line = 1;
  let rowCount = 0;
  let cellCount = 0;
  while (position < text.length) {
    rowCount += 1;
    if (rowCount > MAX_FILE_ROWS) throw tooManyRows();
    const cells: BankCell[] = [];
    const start = position;
    let isQuoteMisplaced = false;
    for (;;) {
      cellCount += 1;
      if (cellCount > MAX_FILE_CELLS) throw tooManyCells();
      const field = fieldAt(text, position, delimiter, () =>
        quoteNotClosed(line + lineBreaksIn(text.slice(start, position))),
      );
      cells.push(textCell(field.text));
      isQuoteMisplaced ||= field.isQuoteMisplaced;
      position = field.end;
      if (text[position] !== delimiter) break;
      position += 1;
    }
    const lineBreak = text.startsWith('\r\n', position) ? 2 : 1;
    const isEmpty = cells.every(({ type }) => type === CellType.EMPTY);
    yield { line, cells: isEmpty ? [] : cells, isQuoteMisplaced };
    line += lineBreaksIn(text.slice(start, position)) + 1;
    position += lineBreak;
  }
}

/** The cell that starts at `start`: it ends at a delimiter, a line break or the end. */
function fieldAt(
  text: string,
  start: number,
  delimiter: string,
  notClosed: () => Error,
): CsvField {
  if (text[start] !== QUOTE) {
    const end = endOfPlain(text, start, delimiter);
    return { text: text.slice(start, end), end, isQuoteMisplaced: false };
  }
  let quoted = '';
  let from = start + 1;
  for (;;) {
    const quote = text.indexOf(QUOTE, from);
    if (quote === -1) throw notClosed();
    quoted += text.slice(from, quote);
    from = quote + 1;
    if (text[from] !== QUOTE) break;
    quoted += QUOTE;
    from += 1;
  }
  const end = endOfPlain(text, from, delimiter);
  const rest = text.slice(from, end);
  return { text: quoted + rest, end, isQuoteMisplaced: rest.trim() !== '' };
}

function endOfPlain(text: string, start: number, delimiter: string): number {
  let end = start;
  while (
    end < text.length &&
    text[end] !== delimiter &&
    text[end] !== '\n' &&
    text[end] !== '\r'
  ) {
    end += 1;
  }
  return end;
}
