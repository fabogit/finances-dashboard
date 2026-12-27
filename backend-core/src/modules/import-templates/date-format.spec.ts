import { parseDateFormat } from './date-format.js';

describe('parseDateFormat', () => {
  it.each([
    ['DD/MM/YYYY', ['DD', '/', 'MM', '/', 'YYYY']],
    ['YYYY-MM-DD', ['YYYY', '-', 'MM', '-', 'DD']],
    ['MM.DD.YYYY', ['MM', '.', 'DD', '.', 'YYYY']],
    ['DD MM YYYY', ['DD', ' ', 'MM', ' ', 'YYYY']],
    ['YYYYMMDD', ['YYYY', 'MM', 'DD']],
  ])('reads %s as a date with no time', (text, pieces) => {
    expect(parseDateFormat(text)).toEqual({ pieces, hasTime: false });
  });

  it.each([
    ['DD/MM/YYYY HH:mm', ['DD', '/', 'MM', '/', 'YYYY', ' ', 'HH', ':', 'mm']],
    [
      'YYYY-MM-DDTHH:mm:ss',
      ['YYYY', '-', 'MM', '-', 'DD', 'T', 'HH', ':', 'mm', ':', 'ss'],
    ],
  ])('reads %s as a date with its time', (text, pieces) => {
    expect(parseDateFormat(text)).toEqual({ pieces, hasTime: true });
  });

  it.each([
    ['', 'nothing'],
    ['dd/mm/yyyy', 'mm is the minutes'],
    ['DD/MM/YY', 'a year of two digits does not say its century'],
    ['D/M/YYYY', 'a day of one digit'],
    ['DD MMM YYYY', 'the name of a month'],
    ['DD/MM', 'no year'],
    ['DD/DD/YYYY', 'the day twice, no month'],
    ['DD/MM/YYYY/DD', 'a fourth piece'],
    ['HH:mm', 'no date'],
    ['HH:mm DD/MM/YYYY', 'the time first'],
    ['DD/MM/YYYY HH', 'an hour with no minutes'],
    ['DD/MM/YYYYHH:mm', 'nothing between date and time'],
    ['DD_MM_YYYY', 'a separator that is not known'],
    [' DD/MM/YYYY', 'a space before'],
    ['DD/MM/YYYY\n', 'a line break after'],
  ])('refuses %j: %s', (text) => {
    expect(parseDateFormat(text)).toBeNull();
  });
});
