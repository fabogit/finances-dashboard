import {
  type CalendarDate,
  calendarDateSchema,
} from '../../../common/calendar-date.js';
import {
  type DateFormat,
  DatePiece,
} from '../../import-templates/date-format.js';
import { type BankCell, cellText, CellType, isTimeOnly } from './bank-sheet.js';
import {
  type Reading,
  readable,
  RowProblemCode,
  unreadable,
} from './import-row.js';

/** What the column of the date holds. */
export interface DateTime {
  date: CalendarDate;
  /** `HH:mm:ss`; null when the format has no time. */
  time: string | null;
}

const DATE_PIECES: ReadonlySet<string> = new Set(Object.values(DatePiece));

const DIGITS = /^[0-9]+$/;

/** A time that exists, with the seconds or without. */
const TIME = /^(?:[01][0-9]|2[0-3]):[0-5][0-9](?::[0-5][0-9])?$/;

const SECOND_MS = 1000;
const LAST_SECOND = '23:59:59';

/**
 * Reads the column of the date. A text, or a number by its digits, must have
 * exactly the format of the template, and a day that exists. A date cell of
 * Excel says its own day, so the format does not count. Never through the
 * local time of the server (D-30, DM-1).
 */
export function readDateTime(
  cell: BankCell,
  format: DateFormat,
): Reading<DateTime> {
  switch (cell.type) {
    case CellType.EMPTY:
      return readable<DateTime>(null);
    case CellType.TEXT:
    case CellType.NUMBER:
      return dateTimeOfText(cellText(cell), format);
    case CellType.DATE:
      return isTimeOnly(cell.value)
        ? unreadable(RowProblemCode.DATE_INVALID)
        : checked(dateTimeOfExcel(cell.value));
    case CellType.UNREADABLE:
      return unreadable(RowProblemCode.CELL_UNREADABLE);
  }
}

/**
 * Reads a time in a column of its own, `HH:mm` or `HH:mm:ss`, or a time cell
 * of Excel. The seconds are always there in the result, so that a csv and an
 * xlsx of the same row give the same candidate and the same exact hash.
 */
export function readTime(cell: BankCell): Reading<string> {
  switch (cell.type) {
    case CellType.EMPTY:
      return readable<string>(null);
    case CellType.TEXT:
      return TIME.test(cell.text)
        ? readable(withSeconds(cell.text))
        : unreadable(RowProblemCode.TIME_INVALID);
    case CellType.DATE:
      return readable(timeOfExcel(cell.value));
    case CellType.NUMBER:
      return unreadable(RowProblemCode.TIME_INVALID);
    case CellType.UNREADABLE:
      return unreadable(RowProblemCode.CELL_UNREADABLE);
  }
}

/** The digits that Excel keeps of a number: a longer one has lost its end. */
const EXCEL_DIGITS = 15;

/** Whether a number is an ID, or another text, that is no longer the one of the bank. */
const hasLostDigits = (cell: BankCell): boolean =>
  cell.type === CellType.NUMBER && Math.abs(cell.value) >= 10 ** EXCEL_DIGITS;

/** Reads a text of the bank, never cut: over `maxLength` it is an error. */
export function readText(cell: BankCell, maxLength: number): Reading<string> {
  if (cell.type === CellType.UNREADABLE || hasLostDigits(cell)) {
    return unreadable(RowProblemCode.CELL_UNREADABLE);
  }
  const text = cellText(cell);
  if (text.length > maxLength) return unreadable(RowProblemCode.TEXT_TOO_LONG);
  return readable(text === '' ? null : text);
}

function dateTimeOfText(text: string, format: DateFormat): Reading<DateTime> {
  const parts = new Map<string, string>();
  let position = 0;
  for (const piece of format.pieces) {
    const part = text.slice(position, position + piece.length);
    position += piece.length;
    if (DATE_PIECES.has(piece)) parts.set(piece, part);
    else if (part !== piece) return unreadable(RowProblemCode.DATE_INVALID);
  }
  const areDigits = [...parts].every(
    ([piece, part]) => part.length === piece.length && DIGITS.test(part),
  );
  if (!areDigits || position !== text.length) {
    return unreadable(RowProblemCode.DATE_INVALID);
  }
  const of = (...pieces: string[]) => pieces.map((piece) => parts.get(piece));
  const { YEAR, MONTH, DAY, HOUR, MINUTE, SECOND } = DatePiece;
  const date = of(YEAR, MONTH, DAY).join('-');
  if (!format.hasTime) return checked({ date, time: null });
  const time = [...of(HOUR, MINUTE), parts.get(SECOND) ?? '00'].join(':');
  return checked({ date, time });
}

/** A date and a time only if both exist. */
function checked(dateTime: DateTime): Reading<DateTime> {
  const { date, time } = dateTime;
  return calendarDateSchema.safeParse(date).success &&
    (time === null || TIME.test(time))
    ? readable(dateTime)
    : unreadable(RowProblemCode.DATE_INVALID);
}

/**
 * The day and the time of a cell, rounded to the second before they are taken
 * apart: Excel keeps a time as a fraction of the day, and 23:59:59.6 is
 * midnight of the next day.
 */
function dateTimeOfExcel(value: Date): { date: CalendarDate; time: string } {
  const rounded = new Date(
    Math.round(value.getTime() / SECOND_MS) * SECOND_MS,
  ).toISOString();
  const [date, time] = rounded.split('T');
  return { date, time: time.slice(0, LAST_SECOND.length) };
}

/** The time of a cell, which has no next day to round to. */
function timeOfExcel(value: Date): string {
  const { date, time } = dateTimeOfExcel(value);
  const isNextDay = date !== value.toISOString().split('T')[0];
  return isNextDay ? LAST_SECOND : time;
}

const withSeconds = (time: string): string =>
  time.length === LAST_SECOND.length ? time : `${time}:00`;
