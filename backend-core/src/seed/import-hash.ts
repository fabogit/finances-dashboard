import { createHash } from 'node:crypto';
import { toIsoDate } from './dates.js';

/**
 * A stand-in for the exact-match hash of an imported row (D-16, D-86): a
 * SHA-256 of the account, the date, the amount, the description and the
 * occurrence number among identical rows, in hex.
 *
 * [TECHNICAL DEBT] D-86 fixes the real composition (import.md § The exact
 * hash): it has the time and not the account. This one has the account and not
 * the time. #93 implements D-86 and aligns the seeded rows and the example
 * bank files with it.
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
