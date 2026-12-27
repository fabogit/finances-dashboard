/*
 * The columns of an import template (import.md § Import templates), as the
 * database, the API and the parser of the files share them. It imports
 * nothing, so that the seed generator can use it too. The shapes are types and
 * not interfaces: Prisma takes only a type as the value of a JSON column.
 */

/** The fields a template can take from a file, by their name in `fields`. */
export const ImportField = {
  DATE: 'date',
  TIME: 'time',
  DESCRIPTION: 'description',
  PAYEE: 'payee',
  NOTES: 'notes',
  AMOUNT: 'amount',
  IN: 'in',
  OUT: 'out',
  FEE: 'fee',
  CURRENCY: 'currency',
  BANK_CATEGORY: 'bankCategory',
  BANK_ID: 'bankId',
  BOOKING_STATUS: 'bookingStatus',
} as const;

export type ImportField = (typeof ImportField)[keyof typeof ImportField];

/**
 * The column of each field. Which of `amount`, `in` and `out` are there
 * depends on the sign convention (template-layout.ts).
 */
export type ImportFields<Column> = Record<
  typeof ImportField.DATE | typeof ImportField.DESCRIPTION,
  Column
> &
  Partial<Record<ImportField, Column>>;

/** Only the rows with `value` in `column`, ignoring case, are read. */
export type ImportRowFilter<Column> = {
  column: Column;
  value: string;
};

/** A file with a header row: a column is the text of its header. */
export type NamedColumns = {
  hasHeader: true;
  fields: ImportFields<string>;
  filter?: ImportRowFilter<string>;
};

/** A file without a header row: a column is its position, from 1. */
export type PositionedColumns = {
  hasHeader: false;
  fields: ImportFields<number>;
  filter?: ImportRowFilter<number>;
};

/** What `ImportTemplate.columns` holds. */
export type ImportColumns = NamedColumns | PositionedColumns;
