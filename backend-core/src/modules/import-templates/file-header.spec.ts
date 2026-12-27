import { normalizeCell, normalizeHeader } from './file-header.js';

describe('normalizeHeader', () => {
  it('removes the spaces around a cell and the empty cells at the end', () => {
    expect(normalizeHeader([' Data ', 'Importo\t', '', '  '])).toEqual([
      'Data',
      'Importo',
    ]);
  });

  it('keeps an empty cell in the middle, which moves the columns after it', () => {
    expect(normalizeHeader(['Data', '', 'Importo'])).toEqual([
      'Data',
      '',
      'Importo',
    ]);
  });

  it('keeps the case, and a delimiter inside a cell', () => {
    expect(normalizeHeader(['DATA;Importo'])).toEqual(['DATA;Importo']);
  });

  it('gives an empty list for a row of empty cells', () => {
    expect(normalizeHeader(['', ' '])).toEqual([]);
  });
});

describe('normalizeCell', () => {
  it('gives one text for an accent written as one character or as two', () => {
    expect(normalizeCell('Attivita\u0300')).toBe('Attivit\u00e0');
    expect(normalizeCell('Attivit\u00e0')).toBe('Attivit\u00e0');
  });
});
