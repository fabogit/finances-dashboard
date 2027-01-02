/**
 * Every date of the seed is a calendar date held as midnight UTC, the way a
 * `DATE` column reaches JavaScript, and is built with `Date.UTC`: the local
 * constructor and getters would give another day ahead of or behind UTC
 * (DM-1, testing.md § Time zone).
 */

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `2026-11-01` as midnight UTC; rejects text that is not a calendar date. */
export function parseIsoDate(text: string): Date {
  const match = ISO_DATE.exec(text);
  if (!match) throw new Error(`Not a date in the form YYYY-MM-DD: ${text}`);
  const [year, month, day] = [match[1], match[2], match[3]].map(Number) as [
    number,
    number,
    number,
  ];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new Error(`Not a calendar date: ${text}`);
  }
  return date;
}

/** The calendar date of a UTC midnight, as `YYYY-MM-DD`. */
export function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * The calendar date at `now` in an IANA time zone, as midnight UTC. This is
 * "today" for a user (D-30): at 23:30 UTC it is already tomorrow in Rome.
 */
export function todayInTimeZone(timeZone: string, now: Date): Date {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const part = (type: string): number =>
    Number(parts.find((p) => p.type === type)?.value);
  return new Date(Date.UTC(part('year'), part('month') - 1, part('day')));
}

/** The date `days` days after (or before, if negative) the given one. */
export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86_400_000);
}

/**
 * The day `day` of a month (`month` from 1 to 12), or the last day of that
 * month when it is shorter: the 30th of February is the 28th or 29th.
 */
export function clampedDate(year: number, month: number, day: number): Date {
  const length = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1, Math.min(day, length)));
}

/** The same day `months` months later (or earlier), clamped to the month. */
export function addMonths(date: Date, months: number): Date {
  const total = date.getUTCFullYear() * 12 + date.getUTCMonth() + months;
  return clampedDate(
    Math.floor(total / 12),
    (total % 12) + 1,
    date.getUTCDate(),
  );
}

/** The first day of the month of the date. */
export function firstOfMonth(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

/** The last day of the month of the date. */
export function lastOfMonth(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0));
}

/** A local time of day, as a `TIME` column reaches JavaScript: on 1970-01-01 UTC. */
export function timeOfDay(hours: number, minutes: number, seconds = 0): Date {
  return new Date(Date.UTC(1970, 0, 1, hours, minutes, seconds));
}

/** The time of a `TIME` column, as `HH:mm:ss`: the inverse of `timeOfDay`. */
export function toIsoTime(time: Date): string {
  return time.toISOString().slice(11, 19);
}
