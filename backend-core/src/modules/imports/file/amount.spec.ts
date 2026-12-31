import { readAmount } from './amount.js';
import { type BankCell, textCell } from './bank-sheet.js';

const DOT = '.';
const COMMA = ',';

/** The cents, or the code of the problem. */
function read(cell: BankCell | string, decimalSeparator: ',' | '.' = COMMA) {
  const reading = readAmount(
    typeof cell === 'string' ? textCell(cell) : cell,
    decimalSeparator,
  );
  return reading.isReadable ? reading.value : reading.code;
}

const number = (value: number): BankCell => ({ type: 'NUMBER', value });

describe('an amount written as text', () => {
  it.each<[string, ',' | '.', number]>([
    ['-86,19', COMMA, -8619],
    ['-86.19', DOT, -8619],
    ['+12,50', COMMA, 1250],
    ['\u221212,50', COMMA, -1250],
    ['12,5', COMMA, 1250],
    ['12', COMMA, 1200],
    ['0,00', COMMA, 0],
    ['-0,00', COMMA, 0],
    ['0,29', COMMA, 29],
    ['1,15', COMMA, 115],
    ['007,10', COMMA, 710],
    ['12,3400', COMMA, 1234],
  ])('%s with "%s" is %i cents, exactly', (text, separator, cents) => {
    expect(read(text, separator)).toBe(cents);
  });

  it.each<[string, ',' | '.', number]>([
    ['1.234,56', COMMA, 123456],
    ['-1.234.567,89', COMMA, -123456789],
    ['1,234.56', DOT, 123456],
    ['1 234,56', COMMA, 123456],
    ['1\u00a0234,56', COMMA, 123456],
    ['1\u202f234,56', COMMA, 123456],
    ["1'234.56", DOT, 123456],
    ['1\u2019234.56', DOT, 123456],
    ['1.234', COMMA, 123400],
  ])('%s with "%s" has thousands', (text, separator, cents) => {
    expect(read(text, separator)).toBe(cents);
  });

  it.each<[string, ',' | '.']>([
    ['12,3,4', COMMA],
    ['12.50', COMMA],
    ['12,50', DOT],
    ['1.23,45', COMMA],
    ['1.2345,00', COMMA],
    ['1234.567,00', COMMA],
    ['1.234 567,00', COMMA],
    ['1.234.567 890,00', COMMA],
    ['1,234,56', COMMA],
    ['12,', COMMA],
    [',50', COMMA],
    ['.', DOT],
    ['-', COMMA],
    ['--5', COMMA],
    ['5-', COMMA],
    ['(5)', COMMA],
    ['- 5', COMMA],
    ['€ 5', COMMA],
    ['5 EUR', COMMA],
    ['1e3', COMMA],
    ['abc', COMMA],
    ['٣', COMMA],
  ])('%s with "%s" is not a number', (text, separator) => {
    expect(read(text, separator)).toBe('AMOUNT_NOT_A_NUMBER');
  });
});

describe('an amount that Excel has as a number', () => {
  it.each([
    [-86.19, -8619],
    [-86.190000000000012, -8619],
    [1.15, 115],
    [0.1 + 0.2, 30],
    [21_474_836.47, 2_147_483_647],
    [-0, 0],
    [1500, 150000],
  ])('%d is %i cents', (value, cents) => {
    expect(read(number(value))).toBe(cents);
  });

  it('is not a date, nor a cell that cannot be read', () => {
    expect(read({ type: 'DATE', value: new Date(0) })).toBe(
      'AMOUNT_NOT_A_NUMBER',
    );
    expect(read({ type: 'UNREADABLE', text: '#N/A' })).toBe('CELL_UNREADABLE');
  });
});

describe('the bounds of an amount', () => {
  it.each<BankCell | string>([
    '12,345',
    '0,001',
    number(12.345),
    number(12.34001),
  ])('more than two decimals is never rounded: %j', (cell) => {
    expect(read(cell)).toBe('AMOUNT_TOO_PRECISE');
  });

  it.each<BankCell | string>([
    '21.474.836,48',
    '-21474836,49',
    '9'.repeat(400),
    number(1e300),
    number(21_474_836.48),
  ])('past a column of the database is out of range: %j', (cell) => {
    expect(read(cell)).toBe('AMOUNT_OUT_OF_RANGE');
  });

  it('takes the first and the last amount that the database holds', () => {
    expect(read('-21474836,48')).toBe(-2_147_483_648);
    expect(read('21474836,47')).toBe(2_147_483_647);
  });

  it('an empty cell is no amount, never 0', () => {
    expect(read('')).toBeNull();
  });
});
