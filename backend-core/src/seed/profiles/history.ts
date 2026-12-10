import { addDays, addMonths, clampedDate, firstOfMonth } from '../dates.js';

/**
 * The calendar a profile fills: `months` full months before the month of
 * `today`, and the month of `today` up to `today` itself. Nothing is ever
 * dated after `today` unless a profile writes a future date on purpose (BAL-10).
 */
export class History {
  /** The first day of the first month: accounts open on it. */
  readonly start: Date;
  /** The first day of every month of the history, the current one last. */
  readonly months: Date[];

  constructor(
    readonly today: Date,
    monthsBefore: number,
  ) {
    this.start = firstOfMonth(addMonths(today, -monthsBefore));
    this.months = Array.from({ length: monthsBefore + 1 }, (_, i) =>
      addMonths(this.start, i),
    );
  }

  /** The day `day` of a month of the history, or `null` if it is after today. */
  at(month: Date, day: number): Date | null {
    const date = clampedDate(
      month.getUTCFullYear(),
      month.getUTCMonth() + 1,
      day,
    );
    return date.getTime() > this.today.getTime() ? null : date;
  }

  /** `days` days before today. */
  daysAgo(days: number): Date {
    return addDays(this.today, -days);
  }
}
