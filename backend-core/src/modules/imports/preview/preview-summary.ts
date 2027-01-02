import type { CalendarDate } from '../../../common/calendar-date.js';
import { toNameKey } from '../../../common/name-key.js';
import type { BankFileResult } from '../file/map-bank-sheet.js';
import type { PreviewTemplate } from './preview-template.js';
import {
  PayeeSource,
  type PreviewRow,
  PreviewRowStatus,
} from './row-preview.js';

/** A payee to create, and how many rows would have it. */
export interface NewPayeeProposal {
  name: string;
  rows: number;
}

/** A category of the bank that the template does not map, and its rows. */
export interface UnmappedBankCategory {
  value: string;
  rows: number;
}

/** How many rows there are of each kind: nothing is dropped in silence (IMP-12). */
export interface PreviewTotals {
  rows: number;
  emptyRows: number;
  filteredRows: number;
  selected: number;
  notBooked: number;
  byStatus: Record<PreviewRowStatus, number>;
}

/** Counts texts ignoring case, each as it is written the first time, in order. */
function countByKey(
  texts: readonly string[],
): Map<string, { text: string; count: number }> {
  const counts = new Map<string, { text: string; count: number }>();
  for (const text of texts) {
    const key = toNameKey(text);
    const seen = counts.get(key);
    if (seen) seen.count += 1;
    else counts.set(key, { text, count: 1 });
  }
  return counts;
}

/** The name of the payee to create for a row; null when there is none to create. */
const newNameOf = ({ payee }: PreviewRow): string | null =>
  payee?.source === PayeeSource.NEW ? payee.name : null;

/**
 * The payees to create, each once (RUL-4). Two names that differ only by case
 * are one payee (D-79), so their rows take the name of the first.
 */
export function proposeNewPayees(rows: readonly PreviewRow[]): {
  rows: PreviewRow[];
  newPayees: NewPayeeProposal[];
} {
  const counts = countByKey(rows.flatMap((row) => newNameOf(row) ?? []));
  return {
    rows: rows.map((row) => {
      const name = newNameOf(row);
      if (row.payee === null || name === null) return row;
      const first = counts.get(toNameKey(name))?.text ?? name;
      return { ...row, payee: { ...row.payee, name: first } };
    }),
    newPayees: [...counts.values()].map(({ text, count }) => ({
      name: text,
      rows: count,
    })),
  };
}

/**
 * The categories of the bank without a mapping, so that the user notices one
 * that the bank renamed.
 */
export function unmappedBankCategories(
  rows: readonly PreviewRow[],
  mappings: PreviewTemplate['categoryMappings'],
): UnmappedBankCategory[] {
  const mapped = new Set(
    mappings.map(({ bankCategory }) => toNameKey(bankCategory)),
  );
  const counts = countByKey(
    rows.flatMap(({ original }) => original.bankCategory ?? []),
  );
  return [...counts]
    .filter(([key]) => !mapped.has(key))
    .map(([, { text, count }]) => ({ value: text, rows: count }));
}

/**
 * The first and the last date of a file, from every date that was read: a csv
 * cut short by a failed download has nothing else that shows it.
 */
export function fileDates(rows: readonly PreviewRow[]): {
  firstDate: CalendarDate | null;
  lastDate: CalendarDate | null;
} {
  // Calendar dates are in order as text.
  const dates = rows.flatMap(({ original }) => original.date ?? []).toSorted();
  return { firstDate: dates.at(0) ?? null, lastDate: dates.at(-1) ?? null };
}

/** Counts the rows of a file. */
export function totalsOf(
  rows: readonly PreviewRow[],
  {
    emptyRows,
    filteredRows,
  }: Pick<BankFileResult, 'emptyRows' | 'filteredRows'>,
): PreviewTotals {
  const withStatus = (status: PreviewRowStatus) =>
    rows.filter((row) => row.status === status).length;
  return {
    rows: rows.length,
    emptyRows,
    filteredRows,
    selected: rows.filter(({ isSelected }) => isSelected).length,
    notBooked: rows.filter(({ notBooked }) => notBooked !== null).length,
    byStatus: {
      [PreviewRowStatus.NEW]: withStatus(PreviewRowStatus.NEW),
      [PreviewRowStatus.ERROR]: withStatus(PreviewRowStatus.ERROR),
      [PreviewRowStatus.BEFORE_STARTING_BALANCE]: withStatus(
        PreviewRowStatus.BEFORE_STARTING_BALANCE,
      ),
    },
  };
}
