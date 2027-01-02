import { createHash } from 'node:crypto';
import type { ImportCandidate } from './file/import-row.js';

/** What stands between two parts of the hash: no text of the import has it. */
const SEPARATOR = '\u0000';

/** The values of a row that its exact hash is made of. */
export type HashedValues = Pick<
  ImportCandidate,
  'date' | 'time' | 'amount' | 'description'
>;

/**
 * The exact hash of a row (`Transaction.importHash`, D-86), a SHA-256 in hex:
 * the same row, imported again from the same file or from an overlapping one,
 * has the same hash. It takes the values of the candidate, never the cells
 * that the preview shows.
 *
 * @param occurrence the number of the row among the identical ones of its
 * file, from 1: two coffees on one day are two transactions.
 */
export function importHashOf(
  { date, time, amount, description }: HashedValues,
  occurrence: number,
): string {
  return createHash('sha256')
    .update([date, time ?? '', amount, description, occurrence].join(SEPARATOR))
    .digest('hex');
}

/**
 * Gives each row of one file its exact hash, numbering the identical rows in
 * the order of the calls (IMP-9). One for each file: another file starts again
 * from 1, so the rows that it repeats have the same hashes (IMP-8).
 */
export function importHasher(): (row: HashedValues) => string {
  const occurrences = new Map<string, number>();
  return (row) => {
    // Two rows are identical when their first hash is the same.
    const first = importHashOf(row, 1);
    const occurrence = (occurrences.get(first) ?? 0) + 1;
    occurrences.set(first, occurrence);
    return occurrence === 1 ? first : importHashOf(row, occurrence);
  };
}
