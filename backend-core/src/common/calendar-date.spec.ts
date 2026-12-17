import {
  calendarDateSchema,
  fromDbDate,
  toDbDate,
  todayInTimeZone,
} from './calendar-date.js';

describe('calendarDateSchema (D-30)', () => {
  it('accepts a calendar date as YYYY-MM-DD', () => {
    expect(calendarDateSchema.parse('2026-03-01')).toBe('2026-03-01');
    expect(calendarDateSchema.parse('2028-02-29')).toBe('2028-02-29');
  });

  it('refuses a day the calendar does not have', () => {
    expect(calendarDateSchema.safeParse('2026-02-30').success).toBe(false);
    expect(calendarDateSchema.safeParse('2026-02-29').success).toBe(false);
    expect(calendarDateSchema.safeParse('2026-13-01').success).toBe(false);
  });

  it('refuses the year 0, which PostgreSQL does not have, and keeps year 1', () => {
    const result = calendarDateSchema.safeParse('0000-01-01');
    expect(result.error?.issues[0].message).toBe(
      'must be a date of year 1 or later',
    );
    expect(calendarDateSchema.parse('0001-01-01')).toBe('0001-01-01');
    expect(calendarDateSchema.parse('9999-12-31')).toBe('9999-12-31');
  });

  it('refuses other forms: a time, another order, an empty value', () => {
    expect(calendarDateSchema.safeParse('2026-03-01T00:00:00Z').success).toBe(
      false,
    );
    expect(calendarDateSchema.safeParse('01/03/2026').success).toBe(false);
    expect(calendarDateSchema.safeParse('').success).toBe(false);
  });
});

describe('toDbDate and fromDbDate (DM-1)', () => {
  it('turn a calendar date into the midnight UTC of a DATE column and back', () => {
    const date = toDbDate('2026-11-01');
    expect(date.toISOString()).toBe('2026-11-01T00:00:00.000Z');
    expect(fromDbDate(date)).toBe('2026-11-01');
  });

  it('read the date with the UTC getters, not the local ones', () => {
    // The tests run in New York, behind UTC: local getters would give 31 October.
    expect(fromDbDate(new Date('2026-11-01T00:00:00.000Z'))).toBe('2026-11-01');
  });
});

describe('todayInTimeZone (D-30)', () => {
  it('is already tomorrow in Rome at 23:30 UTC', () => {
    const now = new Date('2026-11-09T23:30:00.000Z');
    expect(todayInTimeZone('Europe/Rome', now)).toBe('2026-11-10');
  });

  it('is still today in New York at the same instant', () => {
    const now = new Date('2026-11-09T23:30:00.000Z');
    expect(todayInTimeZone('America/New_York', now)).toBe('2026-11-09');
  });

  it('pads month and day', () => {
    const now = new Date('2026-01-05T12:00:00.000Z');
    expect(todayInTimeZone('Europe/Rome', now)).toBe('2026-01-05');
  });
});
