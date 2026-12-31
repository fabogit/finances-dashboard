import { parseDateFormat } from '../../import-templates/date-format.js';
import { type BankCell, textCell } from './bank-sheet.js';
import { readDateTime, readText, readTime } from './cell-values.js';
import type { Reading } from './import-row.js';

const valueOf = <T>(reading: Reading<T>) =>
  reading.isReadable ? reading.value : reading.code;

const excel = (iso: string): BankCell => ({
  type: 'DATE',
  value: new Date(iso),
});
const number = (value: number): BankCell => ({ type: 'NUMBER', value });
const unreadable: BankCell = { type: 'UNREADABLE', text: '#N/A' };

const date = (cell: BankCell | string, format = 'DD/MM/YYYY') =>
  valueOf(
    readDateTime(
      typeof cell === 'string' ? textCell(cell) : cell,
      parseDateFormat(format)!,
    ),
  );

describe('a date', () => {
  it.each([
    ['01/12/2026', 'DD/MM/YYYY', '2026-12-01', null],
    ['12-01-2026', 'MM-DD-YYYY', '2026-12-01', null],
    ['20261201', 'YYYYMMDD', '2026-12-01', null],
    ['2026-12-01 10:30', 'YYYY-MM-DD HH:mm', '2026-12-01', '10:30:00'],
    ['2026-12-01T23:59:58', 'YYYY-MM-DDTHH:mm:ss', '2026-12-01', '23:59:58'],
    ['29/02/2028', 'DD/MM/YYYY', '2028-02-29', null],
  ])('%s is read as %s', (text, format, day, time) => {
    expect(date(text, format)).toEqual({ date: day, time });
  });

  it.each([
    ['31/02/2026', 'DD/MM/YYYY'],
    ['29/02/2026', 'DD/MM/YYYY'],
    ['00/12/2026', 'DD/MM/YYYY'],
    ['01/12/0000', 'DD/MM/YYYY'],
    ['1/12/2026', 'DD/MM/YYYY'],
    ['01/12/26', 'DD/MM/YYYY'],
    ['01-12-2026', 'DD/MM/YYYY'],
    ['01/12/2026 10:30', 'DD/MM/YYYY'],
    ['01/12/2026', 'DD/MM/YYYY HH:mm'],
    ['01/12/2026 24:00', 'DD/MM/YYYY HH:mm'],
    ['01/12/2026 10:60', 'DD/MM/YYYY HH:mm'],
    ['+1/12/2026', 'DD/MM/YYYY'],
    ['oggi', 'DD/MM/YYYY'],
  ])('%s with %s is an error', (text, format) => {
    expect(date(text, format)).toBe('DATE_INVALID');
  });

  it('from a date cell of Excel is right whatever the format of the template', () => {
    expect(date(excel('2026-12-01T00:00:00Z'))).toEqual({
      date: '2026-12-01',
      time: '00:00:00',
    });
    expect(date(excel('2026-12-01T10:30:00Z'), 'YYYYMMDD')).toEqual({
      date: '2026-12-01',
      time: '10:30:00',
    });
  });

  it('is rounded to the second with its time, also over midnight', () => {
    expect(date(excel('2026-12-01T23:59:59.600Z'))).toEqual({
      date: '2026-12-02',
      time: '00:00:00',
    });
    expect(date(excel('2026-12-01T10:29:59.999Z'))).toMatchObject({
      time: '10:30:00',
    });
  });

  it('from a number is its digits, never a day of Excel without a format', () => {
    expect(date(number(20261201), 'YYYYMMDD')).toMatchObject({
      date: '2026-12-01',
    });
    expect(date(number(46357))).toBe('DATE_INVALID');
  });

  it('is not a cell with only a time, nor one that cannot be read, nor an empty one', () => {
    expect(date(excel('1899-12-30T10:30:00Z'))).toBe('DATE_INVALID');
    expect(date(excel('+012026-12-01T00:00:00Z'))).toBe('DATE_INVALID');
    expect(date(unreadable)).toBe('CELL_UNREADABLE');
    expect(date('')).toBeNull();
  });
});

describe('a time in a column of its own', () => {
  const time = (cell: BankCell | string) =>
    valueOf(readTime(typeof cell === 'string' ? textCell(cell) : cell));

  it.each([
    ['10:30', '10:30:00'],
    ['10:30:15', '10:30:15'],
    ['00:00', '00:00:00'],
    ['', null],
  ])('%j is %j', (text, expected) => {
    expect(time(text)).toBe(expected);
  });

  it.each(['24:00', '9:30', '10.30', '10:60', '10:30:60', '10:30 AM', '1030'])(
    '%s is an error',
    (text) => {
      expect(time(text)).toBe('TIME_INVALID');
    },
  );

  it('from a time cell of Excel is rounded to the second, never past the day', () => {
    expect(time(excel('1899-12-30T10:30:00.400Z'))).toBe('10:30:00');
    expect(time(excel('1899-12-30T23:59:59.900Z'))).toBe('23:59:59');
    expect(time(number(0.4375))).toBe('TIME_INVALID');
    expect(time(unreadable)).toBe('CELL_UNREADABLE');
  });
});

describe('a text', () => {
  it('keeps its case and its spaces inside, up to its maximum', () => {
    expect(valueOf(readText(textCell(' Bar  2000 '), 9))).toBe('Bar  2000');
    expect(valueOf(readText(textCell('Bar  2000'), 8))).toBe('TEXT_TOO_LONG');
  });

  it('can come from a number or a date of Excel, and an empty one is none', () => {
    expect(valueOf(readText(number(1234), 100))).toBe('1234');
    expect(valueOf(readText(excel('2026-12-01T00:00:00Z'), 100))).toBe(
      '2026-12-01',
    );
    expect(valueOf(readText(textCell('  '), 100))).toBeNull();
    expect(valueOf(readText(unreadable, 100))).toBe('CELL_UNREADABLE');
  });
});
