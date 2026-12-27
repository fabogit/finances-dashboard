/** The pieces of a date format that stand for a part of the date or the time. */
export const DatePiece = {
  DAY: 'DD',
  MONTH: 'MM',
  YEAR: 'YYYY',
  HOUR: 'HH',
  MINUTE: 'mm',
  SECOND: 'ss',
} as const;

/** How a template writes its dates, ready to read them (#190). */
export interface DateFormat {
  /** In order; a piece that is not a DatePiece is a separator, as written. */
  pieces: readonly string[];
  /** Whether it has the hour and the minutes too. */
  hasTime: boolean;
}

/** The day, the month and the year in any order, then the time or nothing. */
const DATE_FORMAT =
  /^(DD|MM|YYYY)[/. -]?(DD|MM|YYYY)[/. -]?(DD|MM|YYYY)([ T]HH:mm(?::ss)?)?$/;

/** Splits a format before and after each piece, and keeps the separators. */
const PIECES = new RegExp(`(${Object.values(DatePiece).join('|')})`);

/**
 * Reads the format of the dates of a file, such as `DD/MM/YYYY` or
 * `YYYY-MM-DD HH:mm:ss`; null when it is not one that the import can read
 * (import.md § Import templates). Every piece has a fixed width, so a format
 * with no separators, `YYYYMMDD`, is not ambiguous. A year of two digits is
 * refused, because it does not say its century.
 */
export function parseDateFormat(text: string): DateFormat | null {
  const match = DATE_FORMAT.exec(text);
  if (!match) return null;
  const [, first, second, third, time] = match;
  if (new Set([first, second, third]).size !== 3) return null;
  return {
    pieces: text.split(PIECES).filter((piece) => piece !== ''),
    hasTime: time !== undefined,
  };
}
