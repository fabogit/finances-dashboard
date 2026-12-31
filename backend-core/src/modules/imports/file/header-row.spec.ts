import { type TestCell, xlsx } from '../../../../test/support/xlsx.js';
import type {
  ImportColumns,
  NamedColumns,
} from '../../import-templates/import-columns.js';
import { BankFileError } from './bank-file.errors.js';
import type { BankSheet } from './bank-sheet.js';
import { hasHeaderRow, locateColumns } from './header-row.js';
import { readBankFile } from './read-bank-file.js';

const csv = (...lines: string[]): Promise<BankSheet> =>
  readBankFile(new TextEncoder().encode(lines.join('\n')), ';');
const book = (...rows: (TestCell[] | null)[]): Promise<BankSheet> =>
  readBankFile(xlsx({ sheets: [{ rows }] }), null);

const NAMED: NamedColumns = {
  hasHeader: true,
  fields: { date: 'Data', description: 'Descrizione', amount: 'Importo' },
};
const HEADER = 'Data;Descrizione;Importo';

/** The place of each column, or the error with its columns. */
function locate(
  sheet: BankSheet,
  columns: ImportColumns = NAMED,
  startRow: number | null = null,
) {
  try {
    const { header, indexOf, firstRow } = locateColumns(sheet, {
      columns,
      startRow,
    });
    return { header, indexes: Object.fromEntries(indexOf), firstRow };
  } catch (error) {
    if (!(error instanceof BankFileError)) throw error;
    return { code: error.code, columns: error.columns, text: error.message };
  }
}

describe('the header row of a file', () => {
  it('is the first row with every column that the template names', async () => {
    const sheet = await csv('Conto;123;', ';;', HEADER, HEADER);
    expect(locate(sheet)).toEqual({
      header: ['Data', 'Descrizione', 'Importo'],
      indexes: { date: 0, description: 1, amount: 2 },
      firstRow: 3,
    });
  });

  it('can have a column more, and its columns in another order (#190)', async () => {
    const sheet = await csv('Importo;Nuova; Descrizione ;Data;;');
    expect(locate(sheet)).toEqual({
      header: ['Importo', 'Nuova', 'Descrizione', 'Data'],
      indexes: { date: 3, description: 2, amount: 0 },
      firstRow: 1,
    });
  });

  it('is found with its accents written in the other way', async () => {
    const sheet = await csv('Data;Attivita\u0300;Importo');
    const columns: ImportColumns = {
      hasHeader: true,
      fields: { date: 'Data', description: 'Attivit\u00e0', amount: 'Importo' },
    };
    expect(locate(sheet, columns)).toMatchObject({
      indexes: { description: 1 },
    });
  });

  it('is looked for in the first 50 rows', async () => {
    const above = Array.from({ length: 49 }, () => 'x');
    expect(locate(await csv(...above, HEADER))).toMatchObject({ firstRow: 50 });
    expect(locate(await csv(...above, 'x', HEADER))).toMatchObject({
      code: 'COLUMNS_NOT_FOUND',
    });
    const far = Array.from({ length: 50 }, () => null);
    expect(
      locate(await book(...far, ['Data', 'Descrizione', 'Importo'])),
    ).toMatchObject({ code: 'COLUMNS_NOT_FOUND' });
  });

  it('that is missing is an error with the columns missing from the closest row, by their field', async () => {
    const columns: ImportColumns = {
      ...NAMED,
      filter: { column: 'Prodotto', value: 'Conto' },
    };
    const error = locate(
      await csv('Data;x', 'data;Descrizione;Importo', 'Data;Importo'),
      columns,
    );
    expect(error).toMatchObject({
      code: 'COLUMNS_NOT_FOUND',
      columns: ['date', 'filter'],
    });
    expect(error.text).toContain('date, filter');
    expect(error.text).not.toMatch(/Data|Prodotto|sheet/);
  });

  it('in an xlsx is looked for in the first sheet only, and the error says so', async () => {
    const error = locate(await book(['x']));
    expect(error).toMatchObject({
      columns: ['date', 'description', 'amount'],
    });
    expect(error.text).toContain('first sheet, even if it is hidden');
  });

  it('that has a name of the template twice is an error; another name does not matter', async () => {
    expect(locate(await csv('Data;Descrizione;Importo;Importo'))).toMatchObject(
      { code: 'COLUMN_REPEATED', columns: ['amount'] },
    );
    expect(
      locate(await csv('Data;Descrizione;Importo;Note;Note')),
    ).toMatchObject({ firstRow: 1 });
  });
});

describe('a file without a header row', () => {
  const POSITIONED: ImportColumns = {
    hasHeader: false,
    fields: { date: 1, description: 3, amount: 4, notes: 7 },
  };

  it('has its columns by position, from the first row of data', async () => {
    const sheet = await csv('x', '', '1;2;3;4;5;6;7');
    expect(locate(sheet, POSITIONED, 2)).toEqual({
      header: [],
      indexes: { date: 0, description: 2, amount: 3, notes: 6 },
      firstRow: 1,
    });
  });

  it('counts the lines of the file, not its rows', async () => {
    const sheet = await csv('"a', 'b"', '1;2;3;4;5;6;7');
    expect(locate(sheet, POSITIONED, 3)).toMatchObject({ firstRow: 1 });
  });

  it('as a csv must have every position', async () => {
    const error = locate(await csv('x', '1;2;3;4;5'), POSITIONED, 2);
    expect(error).toMatchObject({
      code: 'COLUMN_OUT_OF_RANGE',
      columns: ['notes'],
    });
    expect(error.text).toContain('5 columns');
  });

  it('as an xlsx can end before a column whose cells are all empty', async () => {
    expect(locate(await book(['1', '2', '3', '4']), POSITIONED, 1)).toEqual(
      expect.objectContaining({ firstRow: 0 }),
    );
  });

  it('can have no data', async () => {
    expect(locate(await csv('x'), POSITIONED, 5)).toMatchObject({
      firstRow: 1,
    });
  });
});

describe('the proposal of a template by its header (D-83)', () => {
  const saved = ['Data', 'Importo'];

  it('matches the whole row, whatever the empty cells at the end', async () => {
    expect(hasHeaderRow(await csv('x', ' Data ;Importo;;'), saved)).toBe(true);
    expect(hasHeaderRow(await book(null, ['Data', 'Importo']), saved)).toBe(
      true,
    );
  });

  it('does not match a column more, another case, nor a row past the 50th', async () => {
    expect(hasHeaderRow(await csv('Data;Importo;Note'), saved)).toBe(false);
    expect(hasHeaderRow(await csv('data;Importo'), saved)).toBe(false);
    const above = Array.from({ length: 50 }, () => 'x');
    expect(hasHeaderRow(await csv(...above, 'Data;Importo'), saved)).toBe(
      false,
    );
  });

  it('never matches a template with no saved header', async () => {
    expect(hasHeaderRow(await csv('', 'x'), [])).toBe(false);
  });
});
