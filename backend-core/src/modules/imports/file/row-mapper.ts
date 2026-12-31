import { SignConvention } from '@prisma/client';
import { ACCOUNT_CURRENCY } from '../../../common/currency.js';
import type { DateFormat } from '../../import-templates/date-format.js';
import { BANK_TEXT_MAX_LENGTH } from '../../import-templates/dto/import-template-fields.js';
import { ImportField } from '../../import-templates/import-columns.js';
import { NOTES_MAX_LENGTH } from '../../transactions/dto/transaction-fields.js';
import { type DecimalSeparator, readAmount, withinBounds } from './amount.js';
import { IMPORTED_TEXT_MAX_LENGTH } from './bank-file.limits.js';
import type { BankCell } from './bank-sheet.js';
import { readDateTime, readText, readTime } from './cell-values.js';
import {
  type ImportCandidate,
  type Reading,
  readable,
  type RowProblem,
  RowProblemCode,
  unreadable,
} from './import-row.js';

/** The cell of a field in a row; null when the template does not map the field. */
export type CellOf = (field: ImportField) => BankCell | null;

/** How the rows of a file are read: the same for all of them. */
export interface RowFormat {
  dateFormat: DateFormat;
  /** Whether the time is in the column of the date. */
  isTimeInDate: boolean;
  signConvention: SignConvention;
  decimalSeparator: DecimalSeparator;
  /** Whether money out with this sign is an error to check (unusualOutSign). */
  isOutUnusual: (out: number) => boolean;
}

/** What a row gives: a candidate, or its problems and the fields that were read. */
export type MappedRow =
  | { isCandidate: true; candidate: ImportCandidate }
  | {
      isCandidate: false;
      problems: RowProblem[];
      readable: Partial<ImportCandidate>;
    };

/** The fields of a row; one that has a problem is undefined. */
type ReadFields = {
  [K in keyof ImportCandidate]: ImportCandidate[K] | undefined;
};

/** Reads the cells of one row and keeps their problems, all of them. */
class RowCells {
  readonly problems: RowProblem[] = [];

  constructor(private readonly cellOf: CellOf) {}

  /** The value of a field, null when it is empty or not mapped, undefined with a problem. */
  read<T>(
    field: ImportField,
    readCell: (cell: BankCell) => Reading<T>,
  ): T | null | undefined {
    const cell = this.cellOf(field);
    if (cell === null) return null;
    const reading = readCell(cell);
    return reading.isReadable
      ? reading.value
      : this.refuse(reading.code, field);
  }

  /** The same for a field that a row cannot do without. */
  require<T>(
    field: ImportField,
    readCell: (cell: BankCell) => Reading<T>,
  ): T | undefined {
    const value = this.read(field, readCell);
    return value === null
      ? this.refuse(RowProblemCode.VALUE_MISSING, field)
      : value;
  }

  refuse(code: RowProblemCode, field: ImportField | null): undefined {
    this.problems.push({ code, field });
  }
}

/**
 * Reads every field of a row, so that the user corrects all its problems at
 * once. A field with a problem has no value, and never one of ours.
 */
export function mapRow(cellOf: CellOf, format: RowFormat): MappedRow {
  const cells = new RowCells(cellOf);
  const text = (maxLength: number) => (cell: BankCell) =>
    readText(cell, maxLength);
  const bankText = text(BANK_TEXT_MAX_LENGTH);

  const dateTime = cells.require(ImportField.DATE, (cell) =>
    readDateTime(cell, format.dateFormat),
  );
  const fields: ReadFields = {
    date: dateTime?.date,
    time: format.isTimeInDate
      ? dateTime?.time
      : cells.read(ImportField.TIME, readTime),
    description: cells.require(
      ImportField.DESCRIPTION,
      text(IMPORTED_TEXT_MAX_LENGTH),
    ),
    payee: cells.read(ImportField.PAYEE, text(IMPORTED_TEXT_MAX_LENGTH)),
    notes: cells.read(ImportField.NOTES, text(NOTES_MAX_LENGTH)),
    amount: readNetAmount(cells, format),
    bankCategory: cells.read(ImportField.BANK_CATEGORY, bankText),
    bankId: cells.read(ImportField.BANK_ID, bankText),
    bookingStatus: cells.read(ImportField.BOOKING_STATUS, bankText),
  };
  if (cellOf(ImportField.CURRENCY) !== null) {
    cells.require(ImportField.CURRENCY, readCurrency);
  }
  return cells.problems.length === 0 && isComplete(fields)
    ? { isCandidate: true, candidate: fields }
    : {
        isCandidate: false,
        problems: cells.problems,
        readable: withoutProblems(fields),
      };
}

/** The amount by which the balance moves: with the sign of the account, less the fee. */
function readNetAmount(cells: RowCells, format: RowFormat): number | undefined {
  const amount = readSignedAmount(cells, format);
  const fee = cells.read(ImportField.FEE, (cell) => {
    const reading = readAmount(cell, format.decimalSeparator);
    // It would be added: a refund, or a bank that writes its fees negative.
    return reading.isReadable && (reading.value ?? 0) < 0
      ? unreadable(RowProblemCode.FEE_NEGATIVE)
      : reading;
  });
  if (amount === undefined || fee === undefined) return undefined;
  const net = withinBounds(amount - (fee ?? 0));
  return net.isReadable
    ? (net.value ?? undefined)
    : cells.refuse(net.code, null);
}

function readSignedAmount(
  cells: RowCells,
  { signConvention, decimalSeparator, isOutUnusual }: RowFormat,
): number | undefined {
  const read = (cell: BankCell) => readAmount(cell, decimalSeparator);
  switch (signConvention) {
    case SignConvention.SIGNED:
      return cells.require(ImportField.AMOUNT, read);
    case SignConvention.SIGNED_FLIPPED: {
      const amount = cells.require(ImportField.AMOUNT, read);
      return amount === undefined ? undefined : -amount;
    }
    case SignConvention.IN_OUT: {
      const moneyIn = cells.read(ImportField.IN, read);
      const moneyOut = cells.read(ImportField.OUT, read);
      if (moneyIn === undefined || moneyOut === undefined) return undefined;
      return oneOf(cells, moneyIn ?? 0, moneyOut ?? 0, isOutUnusual);
    }
  }
}

/** The amount of a row with two columns, of which only one is other than 0. */
function oneOf(
  cells: RowCells,
  moneyIn: number,
  moneyOut: number,
  isOutUnusual: RowFormat['isOutUnusual'],
): number | undefined {
  if (moneyIn !== 0 && moneyOut !== 0) {
    return cells.refuse(RowProblemCode.IN_AND_OUT, null);
  }
  if (moneyIn === 0 && moneyOut === 0) {
    return cells.refuse(RowProblemCode.NO_IN_NOR_OUT, null);
  }
  if (moneyIn < 0) {
    return cells.refuse(RowProblemCode.IN_NEGATIVE, ImportField.IN);
  }
  if (isOutUnusual(moneyOut)) {
    return cells.refuse(RowProblemCode.OUT_SIGN_UNUSUAL, ImportField.OUT);
  }
  return moneyIn - Math.abs(moneyOut);
}

/**
 * Which money out has the less frequent sign of its file, or either sign when
 * they are as many (#190). The sign of the column does not count, because
 * some banks write it negative; but one that differs can be a reversal, and
 * only the user knows.
 */
export function unusualOutSign(
  amounts: readonly number[],
): RowFormat['isOutUnusual'] {
  const negative = amounts.filter((amount) => amount < 0).length;
  const positive = amounts.filter((amount) => amount > 0).length;
  if (negative === 0 || positive === 0) return () => false;
  return (out) =>
    (out < 0 && negative <= positive) || (out > 0 && positive <= negative);
}

/** The currency, which must be the one of the accounts, ignoring case (D-07). */
function readCurrency(cell: BankCell): Reading<string> {
  const reading = readText(cell, BANK_TEXT_MAX_LENGTH);
  if (!reading.isReadable || reading.value === null) return reading;
  return reading.value.toUpperCase() === ACCOUNT_CURRENCY
    ? readable(reading.value)
    : unreadable(RowProblemCode.CURRENCY_NOT_EUR);
}

/** Whether every field was read. */
const isComplete = (fields: ReadFields): fields is ImportCandidate =>
  Object.values(fields).every((value) => value !== undefined);

/** Only the fields that were read. */
const withoutProblems = (fields: ReadFields): Partial<ImportCandidate> =>
  Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  );
