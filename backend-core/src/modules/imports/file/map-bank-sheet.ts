import { toNameKey } from '../../../common/name-key.js';
import { parseDateFormat } from '../../import-templates/date-format.js';
import { ImportField } from '../../import-templates/import-columns.js';
import type { TemplateLayout } from '../../import-templates/template-layout.js';
import { type DecimalSeparator, readAmount } from './amount.js';
import { FILTER_COLUMN, type TemplateColumn } from './bank-file.errors.js';
import {
  type BankCell,
  type BankSheet,
  type BankSheetRow,
  cellText,
  CellType,
  EMPTY_CELL,
} from './bank-sheet.js';
import { type LocatedColumns, locateColumns } from './header-row.js';
import {
  type ImportRow,
  ImportRowType,
  type RowProblem,
  RowProblemCode,
} from './import-row.js';
import { mapRow, type RowFormat, unusualOutSign } from './row-mapper.js';

/** What a template says of how to read a file: a saved one, or a mapping made by hand. */
export type ReadingTemplate = Pick<
  TemplateLayout,
  'columns' | 'startRow' | 'signConvention' | 'dateFormat'
> & { decimalSeparator: DecimalSeparator };

/**
 * A bank file read with a template. Every row after the header row is counted
 * once: `rows`, `emptyRows` and `filteredRows` add up to the file (IMP-12).
 */
export interface BankFileResult {
  /** The header row as a template saves it; empty without one. */
  header: string[];
  /** The rows read, in the order of the file, with those that have a problem. */
  rows: ImportRow[];
  emptyRows: number;
  /** The rows that the filter of the template leaves out. */
  filteredRows: number;
  /** Whether another sheet, which was not read, has data too. */
  hasMoreSheets: boolean;
}

/** What the filter says of a row. */
const FilterResult = {
  KEPT: 'KEPT',
  LEFT_OUT: 'LEFT_OUT',
  UNREADABLE: 'UNREADABLE',
} as const;

type FilterResult = (typeof FilterResult)[keyof typeof FilterResult];

/**
 * Reads the rows of a bank file with a template (import.md § Reading and
 * validating the rows). A file without the columns of the template throws a
 * BankFileError; a row that cannot be read is an error row, and the others are
 * read. The same sheet can be read again with another template.
 */
export function mapBankSheet(
  sheet: BankSheet,
  template: ReadingTemplate,
): BankFileResult {
  const located = locateColumns(sheet, template);
  const cellOf = (row: BankSheetRow, column: TemplateColumn) => {
    const index = located.indexOf.get(column);
    // An xlsx leaves out the empty cells at the end of a row.
    return index === undefined ? null : (row.cells[index] ?? EMPTY_CELL);
  };
  const filter = rowFilter(template);
  const kept: { row: BankSheetRow; problem: RowProblemCode | null }[] = [];
  let emptyRows = 0;
  let filteredRows = 0;
  for (const row of sheet.rows.slice(located.firstRow)) {
    if (row.cells.length === 0) {
      emptyRows += 1;
      continue;
    }
    const problem = layoutProblemOf(row, located);
    // Cells out of place would leave out a row for what it does not say.
    const result = problem
      ? FilterResult.KEPT
      : filter(cellOf(row, FILTER_COLUMN));
    switch (result) {
      case FilterResult.LEFT_OUT:
        filteredRows += 1;
        break;
      case FilterResult.UNREADABLE:
        kept.push({ row, problem: RowProblemCode.CELL_UNREADABLE });
        break;
      case FilterResult.KEPT:
        kept.push({ row, problem });
        break;
      default:
        result satisfies never;
    }
  }

  const moneyOut = kept.flatMap(({ row, problem }) => {
    const cell = problem ? null : cellOf(row, ImportField.OUT);
    const out = cell && readAmount(cell, template.decimalSeparator);
    return out?.isReadable && out.value !== null ? [out.value] : [];
  });
  const format = rowFormat(template, unusualOutSign(moneyOut));
  return {
    header: located.header,
    rows: kept.map(({ row, problem }) => {
      const place = { line: row.line, cells: row.cells.map(cellText) };
      if (problem) {
        return errorRow(place, [{ code: problem, field: null }], {});
      }
      const mapped = mapRow((field) => cellOf(row, field), format);
      return mapped.isCandidate
        ? {
            type: ImportRowType.CANDIDATE,
            ...place,
            candidate: mapped.candidate,
          }
        : errorRow(place, mapped.problems, mapped.readable);
    }),
    emptyRows,
    filteredRows,
    hasMoreSheets: sheet.hasMoreSheets,
  };
}

type ErrorRow = Extract<ImportRow, { type: typeof ImportRowType.ERROR }>;

const errorRow = (
  place: Pick<ErrorRow, 'line' | 'cells'>,
  problems: RowProblem[],
  readable: ErrorRow['readable'],
): ErrorRow => ({ type: ImportRowType.ERROR, ...place, problems, readable });

/** Why the cells of a row are not where the header row says; none of them is read. */
function layoutProblemOf(
  { cells, isQuoteMisplaced }: BankSheetRow,
  { width }: LocatedColumns,
): RowProblemCode | null {
  if (isQuoteMisplaced) return RowProblemCode.QUOTE_MISPLACED;
  return width !== null && cells.length !== width
    ? RowProblemCode.CELL_COUNT
    : null;
}

/** Reads the filter of a template on its cell; a template without one keeps every row. */
function rowFilter({
  columns: { filter },
}: ReadingTemplate): (cell: BankCell | null) => FilterResult {
  if (!filter) return () => FilterResult.KEPT;
  const kept = toNameKey(filter.value);
  return (cell) => {
    if (cell?.type === CellType.UNREADABLE) return FilterResult.UNREADABLE;
    const text = cell ? cellText(cell) : '';
    return toNameKey(text) === kept ? FilterResult.KEPT : FilterResult.LEFT_OUT;
  };
}

function rowFormat(
  template: ReadingTemplate,
  isOutUnusual: RowFormat['isOutUnusual'],
): RowFormat {
  const { fields } = template.columns;
  const dateFormat = parseDateFormat(template.dateFormat);
  // The schema of a template refuses it, so this is a defect of the caller.
  if (!dateFormat)
    throw new Error('The date format of a template is not valid');
  return {
    dateFormat,
    isTimeInDate: fields.time !== undefined && fields.time === fields.date,
    signConvention: template.signConvention,
    decimalSeparator: template.decimalSeparator,
    isOutUnusual,
  };
}
