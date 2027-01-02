import {
  addDays,
  addMonths,
  clampedDate,
  firstOfMonth,
  lastOfMonth,
  parseIsoDate,
  timeOfDay,
  toIsoDate,
  toIsoTime,
  todayInTimeZone,
} from './dates.js';

const utc = (y: number, m: number, d: number) =>
  new Date(Date.UTC(y, m - 1, d));

describe('dates (all UTC, DM-1)', () => {
  it('parses an ISO date as midnight UTC and prints it back', () => {
    const d = parseIsoDate('2026-11-01');
    expect(d.getTime()).toBe(Date.UTC(2026, 10, 1));
    expect(toIsoDate(d)).toBe('2026-11-01');
  });

  it('rejects text that is not a calendar date', () => {
    expect(() => parseIsoDate('2026-02-30')).toThrow();
    expect(() => parseIsoDate('2026-13-01')).toThrow();
    expect(() => parseIsoDate('01/11/2026')).toThrow();
    expect(() => parseIsoDate('2026-1-1')).toThrow();
  });

  it('reads a calendar date the same in any time zone (the suite runs in America/New_York)', () => {
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(
      'America/New_York',
    );
    expect(toIsoDate(utc(2026, 11, 1))).toBe('2026-11-01');
    expect(toIsoDate(addMonths(utc(2026, 1, 31), 1))).toBe('2026-02-28');
  });

  it('adds days and months, clamping the day to the length of the month', () => {
    expect(toIsoDate(addDays(utc(2026, 12, 31), 1))).toBe('2027-01-01');
    expect(toIsoDate(addDays(utc(2026, 3, 1), -1))).toBe('2026-02-28');
    expect(toIsoDate(addMonths(utc(2026, 12, 3), -12))).toBe('2025-12-03');
    expect(toIsoDate(addMonths(utc(2026, 3, 31), -1))).toBe('2026-02-28');
    expect(toIsoDate(addMonths(utc(2028, 1, 31), 1))).toBe('2028-02-29');
  });

  it('finds the first and the last day of a month', () => {
    expect(toIsoDate(firstOfMonth(utc(2026, 12, 3)))).toBe('2026-12-01');
    expect(toIsoDate(lastOfMonth(utc(2026, 2, 10)))).toBe('2026-02-28');
  });

  it('builds the day of a month, clamped', () => {
    expect(toIsoDate(clampedDate(2026, 2, 30))).toBe('2026-02-28');
    expect(toIsoDate(clampedDate(2026, 12, 27))).toBe('2026-12-27');
  });

  it('builds a time of day as UTC on 1970-01-01', () => {
    expect(timeOfDay(0, 30).toISOString()).toBe('1970-01-01T00:30:00.000Z');
  });

  it('writes a time of day as the import reads it, HH:mm:ss', () => {
    expect(toIsoTime(timeOfDay(8, 5, 9))).toBe('08:05:09');
  });

  it('finds today in the time zone of the user, not in the local one', () => {
    const now = new Date(Date.UTC(2026, 11, 3, 23, 30));
    // 23:30 UTC is already 00:30 of the next day in Rome (UTC+1 in winter)
    expect(toIsoDate(todayInTimeZone('Europe/Rome', now))).toBe('2026-12-04');
    expect(toIsoDate(todayInTimeZone('America/New_York', now))).toBe(
      '2026-12-03',
    );
    expect(toIsoDate(todayInTimeZone('UTC', now))).toBe('2026-12-03');
  });
});
