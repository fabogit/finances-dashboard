import type { CalendarDate } from '../../../common/calendar-date.js';
import type { ImportField } from '../../import-templates/import-columns.js';

/** Why a row, or one of its cells, cannot be read (import.md § Errors). */
export const RowProblemCode = {
  CELL_COUNT: 'CELL_COUNT',
  QUOTE_MISPLACED: 'QUOTE_MISPLACED',
  CELL_UNREADABLE: 'CELL_UNREADABLE',
  VALUE_MISSING: 'VALUE_MISSING',
  DATE_INVALID: 'DATE_INVALID',
  TIME_INVALID: 'TIME_INVALID',
  AMOUNT_NOT_A_NUMBER: 'AMOUNT_NOT_A_NUMBER',
  AMOUNT_TOO_PRECISE: 'AMOUNT_TOO_PRECISE',
  AMOUNT_OUT_OF_RANGE: 'AMOUNT_OUT_OF_RANGE',
  IN_AND_OUT: 'IN_AND_OUT',
  NO_IN_NOR_OUT: 'NO_IN_NOR_OUT',
  IN_NEGATIVE: 'IN_NEGATIVE',
  OUT_SIGN_UNUSUAL: 'OUT_SIGN_UNUSUAL',
  FEE_NEGATIVE: 'FEE_NEGATIVE',
  CURRENCY_NOT_EUR: 'CURRENCY_NOT_EUR',
  TEXT_TOO_LONG: 'TEXT_TOO_LONG',
} as const;

export type RowProblemCode =
  (typeof RowProblemCode)[keyof typeof RowProblemCode];

/** The value of a cell, or why it has none. Null for an empty cell. */
export type Reading<T> =
  | { isReadable: true; value: T | null }
  | { isReadable: false; code: RowProblemCode };

/** A value that was read. */
export const readable = <T>(value: T | null): Reading<T> => ({
  isReadable: true,
  value,
});

/** A value that was not. */
export const unreadable = (code: RowProblemCode): Reading<never> => ({
  isReadable: false,
  code,
});

/** One thing to correct in a row. */
export interface RowProblem {
  code: RowProblemCode;
  /** The field to correct; null when it is the row, or the two amounts. */
  field: ImportField | null;
}

/** A row of the file as a transaction to be: nothing is saved before the confirm. */
export interface ImportCandidate {
  date: CalendarDate;
  /** `HH:mm:ss`, as the API gives the time of a transaction. */
  time: string | null;
  /** In cents, with the sign of the account and the fee already subtracted. */
  amount: number;
  description: string;
  /** What the bank writes in the payee column, before any cleanup (D-22). */
  payee: string | null;
  notes: string | null;
  bankCategory: string | null;
  bankId: string | null;
  /** As the bank writes it: the preview compares it with the booked value (D-85). */
  bookingStatus: string | null;
}

/** Whether a row gave a candidate. */
export const ImportRowType = {
  CANDIDATE: 'CANDIDATE',
  ERROR: 'ERROR',
} as const;

export type ImportRowType = (typeof ImportRowType)[keyof typeof ImportRowType];

interface ImportRowPlace {
  /** The number the user sees when opening the file, from 1. */
  line: number;
  /**
   * Every cell as text, only to show the row. Never to be read again with the
   * template: a date of Excel is `2026-12-01` here whatever the date format,
   * and the sign of the money out depends on the whole file. The original
   * values, for the confirm and the exact hash, are those of the candidate.
   */
  cells: string[];
}

export type ImportRow =
  | (ImportRowPlace & {
      type: typeof ImportRowType.CANDIDATE;
      candidate: ImportCandidate;
    })
  | (ImportRowPlace & {
      type: typeof ImportRowType.ERROR;
      problems: RowProblem[];
      /** The fields that were read; one with a problem is not here, never with a default. */
      readable: Partial<ImportCandidate>;
    });
