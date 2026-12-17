import { z } from 'zod';

/**
 * The earliest calendar date the API takes. `z.iso.date()` accepts the year
 * 0000, which PostgreSQL does not have (there is no year 0 between 1 BC and
 * AD 1): the database would reject it and the request would be a 500. This
 * bound is what the column can hold, not a rule of the domain.
 */
export const MIN_CALENDAR_DATE = '0001-01-01';

/**
 * A calendar date as the API reads and writes it, `YYYY-MM-DD`, with no time
 * and no time zone (D-30). The code keeps calendar dates as these strings,
 * which compare in calendar order, and turns them into the `Date` of a `DATE`
 * column only at the database, with `toDbDate` and `fromDbDate`.
 */
export const calendarDateSchema = z.iso
  .date()
  .refine((date) => date >= MIN_CALENDAR_DATE, {
    error: 'must be a date of year 1 or later',
  })
  .meta({ description: 'A calendar date, YYYY-MM-DD', example: '2026-03-01' });

/** A calendar date, `YYYY-MM-DD` (D-30). */
export type CalendarDate = string;

/**
 * The `Date` of a `DATE` column for a calendar date: midnight UTC, the way the
 * column reaches JavaScript. Built from the text, never with the local
 * constructor, which would give another day off UTC (DM-1).
 */
export function toDbDate(date: CalendarDate): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

/** The calendar date of a `DATE` column, read with the UTC getters (DM-1). */
export function fromDbDate(date: Date): CalendarDate {
  return date.toISOString().slice(0, 10);
}

/**
 * The calendar date at `now` in an IANA time zone: "today" for a user (D-30).
 * At 23:30 UTC it is already tomorrow in Rome and still today in New York.
 */
export function todayInTimeZone(timeZone: string, now: Date): CalendarDate {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}
