import {
  fileDates,
  proposeNewPayees,
  totalsOf,
  unmappedBankCategories,
} from './preview-summary.js';
import type { PreviewRow, RowPayee } from './row-preview.js';

const row = (change: Partial<PreviewRow> = {}): PreviewRow => ({
  line: 2,
  status: 'NEW',
  isSelected: true,
  cells: [],
  original: {},
  problems: [],
  importedPayee: null,
  payee: null,
  category: null,
  notes: null,
  notBooked: null,
  ...change,
});
const toCreate = (name: string): Partial<PreviewRow> => ({
  payee: { id: null, name, source: 'NEW', ruleId: null },
});
const namesOf = (rows: PreviewRow[]) => rows.map(({ payee }) => payee?.name);

describe('proposeNewPayees (RUL-4)', () => {
  it('proposes each new payee once, with its rows, in the order of the file', () => {
    const known: RowPayee = {
      id: 'x',
      name: 'Esselunga',
      source: 'NAME',
      ruleId: null,
    };
    const { newPayees } = proposeNewPayees([
      row(toCreate('BAR CENTRALE')),
      row({ payee: known }),
      row(toCreate('ACME')),
      row({ status: 'ERROR' }),
      row(toCreate('BAR CENTRALE')),
    ]);
    expect(newPayees).toEqual([
      { name: 'BAR CENTRALE', rows: 2 },
      { name: 'ACME', rows: 1 },
    ]);
  });

  it('makes one payee of two names that differ only by case, as the first is written (D-79)', () => {
    const { rows, newPayees } = proposeNewPayees([
      row(toCreate('Bar Centrale')),
      row(toCreate('BAR CENTRALE')),
    ]);
    expect(newPayees).toEqual([{ name: 'Bar Centrale', rows: 2 }]);
    expect(namesOf(rows)).toEqual(['Bar Centrale', 'Bar Centrale']);
  });
});

describe('unmappedBankCategories', () => {
  it('lists the values of the bank that the template does not map, those of error rows too', () => {
    const of = (
      bankCategory: string | null,
      change: Partial<PreviewRow> = {},
    ) => row({ original: { bankCategory }, ...change });
    expect(
      unmappedBankCategories(
        [
          of('Ristoranti'),
          of('SPESA'),
          of(null),
          of('ristoranti', { status: 'ERROR' }),
          row(),
        ],
        [{ bankCategory: 'Spesa', categoryId: 'x' }],
      ),
    ).toEqual([{ value: 'Ristoranti', rows: 2 }]);
  });
});

describe('fileDates', () => {
  it('gives the first and the last date of the rows, those with an error too', () => {
    const on = (date: string) => row({ original: { date } });
    expect(
      fileDates([on('2026-10-05'), row({ status: 'ERROR' }), on('2026-10-03')]),
    ).toEqual({ firstDate: '2026-10-03', lastDate: '2026-10-05' });
    expect(
      fileDates([row({ status: 'ERROR', original: { date: '2026-10-01' } })]),
    ).toEqual({ firstDate: '2026-10-01', lastDate: '2026-10-01' });
  });

  it('gives none without a date', () => {
    expect(fileDates([row()])).toEqual({ firstDate: null, lastDate: null });
  });
});

describe('totalsOf', () => {
  it('counts every row once by its status, with what the file left out', () => {
    expect(
      totalsOf(
        [
          row(),
          row({ isSelected: false, notBooked: { bankStatus: null } }),
          row({ status: 'ERROR', isSelected: false }),
        ],
        { emptyRows: 3, filteredRows: 4 },
      ),
    ).toEqual({
      rows: 3,
      emptyRows: 3,
      filteredRows: 4,
      selected: 1,
      notBooked: 1,
      byStatus: { NEW: 2, ERROR: 1, BEFORE_STARTING_BALANCE: 0 },
    });
  });
});
