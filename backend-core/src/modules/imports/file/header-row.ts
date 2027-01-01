import { normalizeHeader } from '../../import-templates/file-header.js';
import {
  ImportField,
  type NamedColumns,
  type PositionedColumns,
} from '../../import-templates/import-columns.js';
import type { TemplateLayout } from '../../import-templates/template-layout.js';
import {
  columnOutOfRange,
  columnRepeated,
  columnsNotFound,
  FILTER_COLUMN,
  type TemplateColumn,
} from './bank-file.errors.js';
import { HEADER_SEARCH_ROWS } from './bank-file.limits.js';
import { type BankSheet, BankSheetType, cellText } from './bank-sheet.js';

/** Where a file has what a template reads. */
export interface LocatedColumns {
  /** The header row, as a template saves it; empty without one. */
  header: string[];
  /** The place of each column in a row, from 0. */
  indexOf: ReadonlyMap<TemplateColumn, number>;
  /** The first row of data, as its place in the rows of the sheet. */
  firstRow: number;
  /** The cells that every row of a csv must have; null for an xlsx, which can leave out the last ones. */
  width: number | null;
}

/**
 * Finds the columns of a template in a file, by the names of a header row or
 * by position. Throws a BankFileError when one is not there: a file with
 * another layout is never read in part.
 */
export function locateColumns(
  sheet: BankSheet,
  { columns, startRow }: Pick<TemplateLayout, 'columns' | 'startRow'>,
): LocatedColumns {
  return columns.hasHeader
    ? locateByName(sheet, columns)
    : locateByPosition(sheet, columns, startRow ?? 1);
}

/**
 * Whether one of the first rows of a file is exactly the header saved in a
 * template, which is then proposed (D-83). A sheet read only in its first
 * HEADER_SEARCH_ROWS rows gives the same answer.
 */
export function hasHeaderRow(
  sheet: BankSheet,
  header: readonly string[],
): boolean {
  if (header.length === 0) return false;
  return headerCandidates(sheet).some(
    (cells) =>
      cells.length === header.length &&
      cells.every((cell, i) => cell === header[i]),
  );
}

/** The first rows, as header rows. */
const headerCandidates = ({ rows }: BankSheet): string[][] =>
  rows
    .slice(0, HEADER_SEARCH_ROWS)
    .map(({ cells }) => normalizeHeader(cells.map(cellText)));

/** The columns that a template names, in the order of ImportField. */
function namedColumns<Column extends string | number>({
  fields,
  filter,
}: {
  fields: Partial<Record<ImportField, Column>>;
  filter?: { column: Column };
}): [TemplateColumn, Column][] {
  const named = Object.values(ImportField).flatMap(
    (field): [TemplateColumn, Column][] => {
      const column = fields[field];
      return column === undefined ? [] : [[field, column]];
    },
  );
  return filter ? [...named, [FILTER_COLUMN, filter.column]] : named;
}

/**
 * The first row with every name is the header row. When none is, the error is
 * about the row that has the most of them: the bank renamed the others.
 */
function locateByName(sheet: BankSheet, columns: NamedColumns): LocatedColumns {
  const named = namedColumns(columns);
  const isXlsx = sheet.type === BankSheetType.XLSX;
  let missing = named.map(([column]) => column);
  for (const [i, header] of headerCandidates(sheet).entries()) {
    const names = new Set(header);
    const absent = named.filter(([, name]) => !names.has(name));
    if (absent.length > 0) {
      if (absent.length < missing.length) {
        missing = absent.map(([column]) => column);
      }
      continue;
    }
    const repeated = named.filter(
      ([, name]) => header.indexOf(name) !== header.lastIndexOf(name),
    );
    if (repeated.length > 0) {
      throw columnRepeated(repeated.map(([column]) => column));
    }
    return {
      header,
      indexOf: new Map(
        named.map(([column, name]) => [column, header.indexOf(name)]),
      ),
      firstRow: i + 1,
      width: isXlsx ? null : sheet.rows[i].cells.length,
    };
  }
  throw columnsNotFound(missing, isXlsx);
}

function locateByPosition(
  sheet: BankSheet,
  columns: PositionedColumns,
  startRow: number,
): LocatedColumns {
  const { rows } = sheet;
  const start = rows.findIndex(({ line }) => line >= startRow);
  const firstRow = start === -1 ? rows.length : start;
  const named = namedColumns(columns);
  const indexOf = new Map(
    named.map(([column, position]) => [column, position - 1]),
  );
  const first = rows.slice(firstRow).find(({ cells }) => cells.length > 0);
  if (sheet.type === BankSheetType.XLSX || first === undefined) {
    return { header: [], indexOf, firstRow, width: null };
  }
  const width = first.cells.length;
  const outside = named.filter(([, position]) => position > width);
  if (outside.length > 0) {
    throw columnOutOfRange(
      outside.map(([column]) => column),
      width,
    );
  }
  return { header: [], indexOf, firstRow, width };
}
