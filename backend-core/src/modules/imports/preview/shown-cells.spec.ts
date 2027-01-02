import { namedCells, savableHeader, shownCells } from './shown-cells.js';

describe('shownCells', () => {
  it('leaves a row of up to 1,000 characters as it is', () => {
    const cells = ['a'.repeat(900), '', 'b'.repeat(100)];
    expect(shownCells(cells)).toEqual(cells);
  });

  it('shares 1,000 characters among the cells of a longer row', () => {
    expect(shownCells(['a'.repeat(901), 'short', 'b'.repeat(200)])).toEqual([
      `${'a'.repeat(333)}…`,
      'short',
      'b'.repeat(200),
    ]);
  });

  it('shows no more than 100 cells', () => {
    const cells = Array.from({ length: 101 }, (_, i) => String(i));
    expect(shownCells(cells)).toEqual(cells.slice(0, 100));
    expect(shownCells(Array<string>(5000).fill('x'.repeat(50)))).toEqual(
      Array<string>(100).fill(`${'x'.repeat(10)}…`),
    );
  });

  it('never cuts a character in half', () => {
    expect(shownCells([`${'a'.repeat(999)}😀 and more`])).toEqual([
      `${'a'.repeat(999)}…`,
    ]);
  });
});

describe('savableHeader', () => {
  it('gives the header that a template can save, and nothing for a longer one', () => {
    const longest = Array<string>(100).fill('n'.repeat(100));
    expect(savableHeader(longest)).toEqual(longest);
    expect(savableHeader([...longest, 'x'])).toEqual([]);
    expect(savableHeader(['Date', 'n'.repeat(101)])).toEqual([]);
  });
});

// The first rows of a file whose columns are not known yet: a name that lost
// its end would never be found in the file again.
describe('namedCells', () => {
  it('keeps whole every cell that can be the name of a column', () => {
    const cells = Array<string>(100).fill('n'.repeat(100));
    expect(namedCells(cells)).toEqual(cells);
  });

  it('cuts a cell that no template can name, and the cells after the 100th', () => {
    expect(
      namedCells(['n'.repeat(101), ...Array<string>(100).fill('x')]),
    ).toEqual([`${'n'.repeat(100)}…`, ...Array<string>(99).fill('x')]);
  });
});
