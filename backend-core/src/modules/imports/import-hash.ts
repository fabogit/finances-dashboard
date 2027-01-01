import { createHash } from 'node:crypto';
import type { ImportCandidate } from './file/import-row.js';

/** What stands between two parts of the hash: no text of the import has it. */
const SEPARATOR = '\u0000';

/**
 * The exact hash of a row (`Transaction.importHash`, D-86), a SHA-256 in hex:
 * the same row, imported again from the same file or from an overlapping one,
 * has the same hash. It takes the values of the candidate, never the cells
 * that the preview shows. The seeded rows still have the hash of
 * `src/seed/import-hash.ts`, until #192 uses this one.
 *
 * @param occurrence the number of the row among the identical ones of its
 * file, from 1: two coffees on one day are two transactions.
 */
export function importHashOf(
  {
    date,
    time,
    amount,
    description,
  }: Pick<ImportCandidate, 'date' | 'time' | 'amount' | 'description'>,
  occurrence: number,
): string {
  return createHash('sha256')
    .update([date, time ?? '', amount, description, occurrence].join(SEPARATOR))
    .digest('hex');
}
