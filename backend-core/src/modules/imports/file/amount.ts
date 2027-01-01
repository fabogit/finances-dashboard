import { isValidCents } from '../../../common/money.schema.js';
import type { DECIMAL_SEPARATORS } from '../../import-templates/dto/import-template-fields.js';
import { type BankCell, CellType } from './bank-sheet.js';
import {
  type Reading,
  readable,
  RowProblemCode,
  unreadable,
} from './import-row.js';

/** What separates the decimals of an amount, as the template says. */
export type DecimalSeparator = (typeof DECIMAL_SEPARATORS)[number];

/** The spaces and the apostrophes that a bank writes between the thousands. */
const THOUSANDS_SPACES = " \u00a0\u202f'\u2019";

/**
 * A sign, the units with or without the thousands, the decimals. The thousands
 * are groups of three with one separator, the same in the whole amount.
 */
const amountPattern = (decimal: string, thousands: string): RegExp =>
  new RegExp(
    `^([-+\u2212]?)([0-9]+|[0-9]{1,3}([${thousands}${THOUSANDS_SPACES}])[0-9]{3}(?:\\3[0-9]{3})*)(?:[${decimal}]([0-9]+))?$`,
  );

/** The dot and the comma swap their parts: the one that is not for the decimals is for the thousands. */
const AMOUNT: Record<DecimalSeparator, RegExp> = {
  ',': amountPattern(',', '.'),
  '.': amountPattern('.', ','),
};

const DECIMALS = 2;
const CENTS = 10 ** DECIMALS;

/**
 * How far from a whole number of cents a number of Excel can be, in cents: the
 * error of a decimal kept in binary (−86.190000000000012), for any amount that
 * the database holds, and far less than a third decimal.
 */
const BINARY_ERROR = 1e-6;

/**
 * Reads an amount as exact cents, with its sign as written (D-59). A text is
 * read on its digits, never through a number with decimals. More than two
 * decimals are an error and are not rounded, unless the others are zeros: a
 * cent of difference would never be noticed.
 */
export function readAmount(
  cell: BankCell,
  decimalSeparator: DecimalSeparator,
): Reading<number> {
  switch (cell.type) {
    case CellType.EMPTY:
      return readable<number>(null);
    case CellType.NUMBER:
      return centsOfNumber(cell.value);
    case CellType.TEXT:
      return centsOfText(cell.text, AMOUNT[decimalSeparator]);
    case CellType.DATE:
      return unreadable(RowProblemCode.AMOUNT_NOT_A_NUMBER);
    case CellType.UNREADABLE:
      return unreadable(RowProblemCode.CELL_UNREADABLE);
  }
}

function centsOfNumber(value: number): Reading<number> {
  const cents = Math.round(value * CENTS);
  if (isValidCents(cents) && Math.abs(value * CENTS - cents) > BINARY_ERROR) {
    return unreadable(RowProblemCode.AMOUNT_TOO_PRECISE);
  }
  return withinBounds(cents);
}

function centsOfText(text: string, pattern: RegExp): Reading<number> {
  const match = pattern.exec(text);
  if (!match) return unreadable(RowProblemCode.AMOUNT_NOT_A_NUMBER);
  const [, sign, units, , decimals = ''] = match;
  if (/[^0]/.test(decimals.slice(DECIMALS))) {
    return unreadable(RowProblemCode.AMOUNT_TOO_PRECISE);
  }
  const cents = Number(
    units.replace(/[^0-9]/g, '') +
      decimals.slice(0, DECIMALS).padEnd(DECIMALS, '0'),
  );
  return withinBounds(sign === '' || sign === '+' ? cents : -cents);
}

/** An amount that a column of the database holds; −0 becomes 0. */
export function withinBounds(cents: number): Reading<number> {
  return isValidCents(cents)
    ? readable(cents + 0)
    : unreadable(RowProblemCode.AMOUNT_OUT_OF_RANGE);
}
