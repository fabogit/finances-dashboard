import { createHash } from 'node:crypto';
import { toIsoDate } from './dates.js';

/**
 * A stand-in for the exact-match hash of an imported row (D-16, D-86): a
 * SHA-256 of the account, the date, the amount, the description and the
 * occurrence number among identical rows, in hex.
 *
 * [TECHNICAL DEBT] The real composition is the import's (#93, D-86). Until it
 * is decided the seed only needs a value that is stable, different for
 * identical rows (IMP-9) and unique per account; when #93 picks the
 * composition, the seeded rows and the example bank files are aligned with it.
 */
export function provisionalImportHash(
  accountId: string,
  date: Date,
  amount: number,
  description: string,
  occurrence: number,
): string {
  return createHash('sha256')
    .update(
      [
        accountId,
        toIsoDate(date),
        String(amount),
        description,
        String(occurrence),
      ].join('\u0000'),
    )
    .digest('hex');
}
