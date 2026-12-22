import { z } from 'zod';
import {
  calendarDateSchema,
  CalendarDate,
  MIN_CALENDAR_DATE,
} from '../../common/calendar-date.js';

/*
 * The cursor of the search: where the next page starts, in the order of the
 * list (date, then when it was written, then id, all newest first). It holds
 * the values of the last transaction of a page, not a reference to it, so it
 * stays valid when that transaction is deleted, and it can only position the
 * search inside the transactions of the user, which the scoped client reads:
 * a cursor made from another user's row finds nothing of theirs (F2 of the
 * plan of #74).
 */

/** The position after which the next page starts. */
export interface SearchPosition {
  date: CalendarDate;
  createdAt: Date;
  id: string;
}

const positionSchema = z.object({
  d: calendarDateSchema,
  // From year 1, as `d`: PostgreSQL has no year 0.
  c: z.iso.datetime().refine((instant) => instant >= MIN_CALENDAR_DATE),
  i: z.uuid(),
});

/** The opaque cursor of a position: base64url of a small JSON. */
export function encodeCursor(position: SearchPosition): string {
  return Buffer.from(
    JSON.stringify({
      d: position.date,
      c: position.createdAt.toISOString(),
      i: position.id,
    }),
  ).toString('base64url');
}

/** The position of a cursor; null when it is not one this module wrote. */
export function decodeCursor(cursor: string): SearchPosition | null {
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const parsed = positionSchema.safeParse(json);
  if (!parsed.success) return null;
  return {
    date: parsed.data.d,
    createdAt: new Date(parsed.data.c),
    id: parsed.data.i,
  };
}
