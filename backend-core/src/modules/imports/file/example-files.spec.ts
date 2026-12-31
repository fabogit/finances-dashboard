import {
  candidateOf,
  readExample,
} from '../../../../test/support/bank-files.js';
import type { ImportCandidate } from './import-row.js';
import { mapBankSheet, type ReadingTemplate } from './map-bank-sheet.js';

/*
 * The example files with the layouts that banks really use, and data that are
 * invented: lines above the header row, money in and out in two columns, two
 * accounts in one file with fees. `bank-files.spec.ts` of the seed reads the
 * ones with the layout of the templates of `demo`.
 */

const sum = (rows: ImportCandidate[]) =>
  rows.reduce((total, { amount }) => total + amount, 0);

describe('header-on-row-18.xlsx and header-on-row-19.xlsx', () => {
  const template: ReadingTemplate = {
    columns: {
      hasHeader: true,
      fields: {
        date: 'Data',
        description: 'Operazione',
        notes: 'Dettagli',
        amount: 'Importo',
        currency: 'Valuta',
        bankCategory: 'Categoria',
        bookingStatus: 'Contabilizzazione',
      },
    },
    startRow: null,
    signConvention: 'SIGNED',
    dateFormat: 'DD/MM/YYYY',
    decimalSeparator: ',',
  };
  const read = async (row: number) =>
    mapBankSheet(
      await readExample(`header-on-row-${row}.xlsx`, null),
      template,
    );

  it('are read by one template, whatever the lines above the header (#190)', async () => {
    const [a, b] = [await read(18), await read(19)];
    expect(a.rows.map(candidateOf)).toEqual(b.rows.map(candidateOf));
    expect(a.rows.map(({ line }) => line)[0]).toBe(19);
    expect(b.rows.map(({ line }) => line)[0]).toBe(20);
    expect(a.rows).toHaveLength(8);
    expect(sum(a.rows.map(candidateOf))).toBe(
      -320 - 120 - 120 - 1000 + 1999 - 5540 - 8000 - 250,
    );
    expect(candidateOf(a.rows[0])).toEqual({
      date: '2031-05-20',
      time: null,
      amount: -320,
      description: 'Pagamento Pos',
      payee: null,
      notes: 'Forno Qwerty',
      bankCategory: 'Altre uscite',
      bankId: null,
      bookingStatus: 'NON CONTABILIZZATO',
    });
  });
});

describe('money-in-and-out.xlsx', () => {
  it('has money in and money out in two columns, the second one negative', async () => {
    const { rows, emptyRows, header } = mapBankSheet(
      await readExample('money-in-and-out.xlsx', null),
      {
        columns: {
          hasHeader: true,
          fields: {
            date: 'Data_Operazione',
            description: 'Descrizione_Completa',
            in: 'Entrate',
            out: 'Uscite',
            bookingStatus: 'Stato',
          },
        },
        startRow: null,
        signConvention: 'IN_OUT',
        dateFormat: 'DD/MM/YYYY',
        decimalSeparator: ',',
      },
    );
    expect(header).toHaveLength(7);
    expect(emptyRows).toBe(0);
    expect(
      rows.map(candidateOf).map(({ date, amount }) => [date, amount]),
    ).toEqual([
      ['2031-03-28', -4150],
      ['2031-03-20', -705],
      ['2031-03-15', -30000],
      ['2031-03-10', 150000],
      ['2031-03-09', -1230],
    ]);
  });
});

describe('two-accounts.csv', () => {
  const read = async (product: string) =>
    mapBankSheet(await readExample('two-accounts.csv', ','), {
      columns: {
        hasHeader: true,
        fields: {
          date: 'Started Date',
          time: 'Started Date',
          description: 'Description',
          amount: 'Amount',
          fee: 'Fee',
          currency: 'Currency',
          bookingStatus: 'State',
        },
        filter: { column: 'Product', value: product },
      },
      startRow: null,
      signConvention: 'SIGNED',
      dateFormat: 'YYYY-MM-DD HH:mm:ss',
      decimalSeparator: '.',
    });

  it('gives the rows of one account and the count of the others (#190)', async () => {
    const [current, deposit] = [await read('current'), await read('Deposit')];
    expect(current.rows).toHaveLength(5);
    expect(current.filteredRows).toBe(3);
    expect(deposit.rows).toHaveLength(3);
    expect(deposit.filteredRows).toBe(5);
    expect(candidateOf(current.rows[1])).toMatchObject({
      date: '2031-06-01',
      time: '23:50:00',
      amount: -2020,
      description: 'Piekarnia Zmyślona Łódź',
    });
  });

  it('has fees: the sum of the candidates is the change of the balance (#190)', async () => {
    // The Balance column starts from 0 on both accounts and ends at these.
    const completed = (rows: ImportCandidate[]) =>
      rows.filter(({ bookingStatus }) => bookingStatus === 'COMPLETED');
    const [current, deposit] = [await read('Current'), await read('Deposit')];
    expect(sum(completed(current.rows.map(candidateOf)))).toBe(8480);
    expect(sum(completed(deposit.rows.map(candidateOf)))).toBe(10008);
  });
});
