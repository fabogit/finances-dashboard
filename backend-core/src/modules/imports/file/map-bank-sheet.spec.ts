import { candidateOf } from '../../../../test/support/bank-files.js';
import {
  cell,
  partsOf,
  type TestCell,
  type TestSheet,
  xlsx,
  zip,
} from '../../../../test/support/xlsx.js';
import type { ImportColumns } from '../../import-templates/import-columns.js';
import { importHashOf } from '../import-hash.js';
import type { BankFileError } from './bank-file.errors.js';
import type { ImportRow } from './import-row.js';
import { mapBankSheet, type ReadingTemplate } from './map-bank-sheet.js';
import { readBankFile } from './read-bank-file.js';

const HEADER = 'Data;Descrizione;Importo';

type Fields = Partial<ImportColumns['fields']>;

/** A template of the columns of HEADER, and of what a test adds. */
function template(
  fields: Fields = {},
  rest: Partial<ReadingTemplate> & { filter?: ImportColumns['filter'] } = {},
): ReadingTemplate {
  const { filter, ...others } = rest;
  return {
    columns: {
      hasHeader: true,
      fields: {
        date: 'Data',
        description: 'Descrizione',
        amount: 'Importo',
        ...fields,
      },
      ...(filter && { filter }),
    } as ImportColumns,
    startRow: null,
    signConvention: 'SIGNED',
    dateFormat: 'DD/MM/YYYY',
    decimalSeparator: ',',
    ...others,
  };
}

const IN_OUT = template(
  { amount: undefined, in: 'Entrate', out: 'Uscite' },
  { signConvention: 'IN_OUT' },
);
const IN_OUT_HEADER = 'Data;Descrizione;Entrate;Uscite';

const readCsv = async (lines: string[], t: ReadingTemplate = template()) =>
  mapBankSheet(
    await readBankFile(new TextEncoder().encode(lines.join('\n')), ';'),
    t,
  );
const readXlsx = async (sheet: TestSheet, t: ReadingTemplate = template()) =>
  mapBankSheet(await readBankFile(xlsx({ sheets: [sheet] }), null), t);

/** Each row as its cents, or the codes of its problems with their field. */
const outcomes = (rows: ImportRow[]) =>
  rows.map((row) =>
    row.type === 'CANDIDATE'
      ? row.candidate.amount
      : row.problems
          .map(({ code, field }) => `${code} ${field ?? '-'}`)
          .join(', '),
  );

describe('a row that cannot be read', () => {
  it('IMP-3: is an error with its reason and its original values, and no default', async () => {
    const { rows } = await readCsv([
      HEADER,
      '31/02/2026;BAR CENTRALE;-1,20',
      '03/12/2026;ESSELUNGA;12,3,4',
      '04/12/2026;ENI;-50,00',
    ]);
    expect(rows).toEqual([
      {
        type: 'ERROR',
        line: 2,
        cells: ['31/02/2026', 'BAR CENTRALE', '-1,20'],
        problems: [{ code: 'DATE_INVALID', field: 'date' }],
        readable: expect.objectContaining({
          description: 'BAR CENTRALE',
          amount: -120,
        }) as unknown,
      },
      {
        type: 'ERROR',
        line: 3,
        cells: ['03/12/2026', 'ESSELUNGA', '12,3,4'],
        problems: [{ code: 'AMOUNT_NOT_A_NUMBER', field: 'amount' }],
        readable: expect.objectContaining({ date: '2026-12-03' }) as unknown,
      },
      {
        type: 'CANDIDATE',
        line: 4,
        cells: ['04/12/2026', 'ENI', '-50,00'],
        candidate: {
          date: '2026-12-04',
          time: null,
          amount: -5000,
          description: 'ENI',
          payee: null,
          notes: null,
          bankCategory: null,
          bankId: null,
          bookingStatus: null,
        },
      },
    ]);
    expect(rows[0]).not.toHaveProperty('readable.date');
    expect(rows[1]).not.toHaveProperty('readable.amount');
  });

  it('names each empty cell that it needs', async () => {
    const { rows } = await readCsv([HEADER, ';;x', '01/12/2026;;']);
    expect(outcomes(rows)).toEqual([
      'VALUE_MISSING date, VALUE_MISSING description, AMOUNT_NOT_A_NUMBER amount',
      'VALUE_MISSING description, VALUE_MISSING amount',
    ]);
  });

  it('in a csv has more or fewer cells than the header, or a quote out of place', async () => {
    const { rows } = await readCsv([
      HEADER,
      '01/12/2026;BAR;ROMA;-1,20',
      '01/12/2026;BAR',
      '"01/12/2026";"BAR "GINO"";-1,20',
      '01/12/2026;BAR;-1,20',
    ]);
    expect(outcomes(rows)).toEqual([
      'CELL_COUNT -',
      'CELL_COUNT -',
      'QUOTE_MISPLACED -',
      -120,
    ]);
    expect(rows[0]).toMatchObject({
      cells: ['01/12/2026', 'BAR', 'ROMA', '-1,20'],
      readable: {},
    });
  });

  it('in an xlsx can end before its last columns, which are empty', async () => {
    const { rows } = await readXlsx(
      {
        rows: [
          ['Data', 'Descrizione', 'Importo', 'Note'],
          ['01/12/2026', 'BAR', -1.2],
          ['01/12/2026', 'BAR'],
        ],
      },
      template({ notes: 'Note' }),
    );
    expect(outcomes(rows)).toEqual([-120, 'VALUE_MISSING amount']);
  });

  it('can have a text over the maximum of its field, only if the template reads it', async () => {
    const long = (length: number) => 'x'.repeat(length);
    const header = `${HEADER};Payee;Note;Categoria;ID;Stato;Altro`;
    const t = template({
      payee: 'Payee',
      notes: 'Note',
      bankCategory: 'Categoria',
      bankId: 'ID',
      bookingStatus: 'Stato',
    });
    const row = (extra: number) =>
      [
        '01/12/2026',
        long(1000 + extra),
        '1',
        long(1000 + extra),
        long(500 + extra),
        long(100 + extra),
        long(100 + extra),
        long(100 + extra),
        long(5000),
      ].join(';');
    const { rows } = await readCsv([header, row(0), row(1)], t);
    expect(outcomes(rows)).toEqual([
      100,
      [
        'description',
        'payee',
        'notes',
        'bankCategory',
        'bankId',
        'bookingStatus',
      ]
        .map((field) => `TEXT_TOO_LONG ${field}`)
        .join(', '),
    ]);
  });

  it('can have a text that Excel keeps as a number and has already cut', async () => {
    const { rows } = await readXlsx(
      {
        rows: [
          ['Data', 'Descrizione', 'Importo', 'ID'],
          ['01/12/2026', 'BAR', 1, 999999999999999],
          ['01/12/2026', 'BAR', 1, 1234567890123456],
          ['01/12/2026', 1234567890123456, 1, 1],
        ],
      },
      template({ bankId: 'ID' }),
    );
    expect(candidateOf(rows[0]).bankId).toBe('999999999999999');
    expect(outcomes(rows).slice(1)).toEqual([
      'CELL_UNREADABLE bankId',
      'CELL_UNREADABLE description',
    ]);
  });

  it('with merged cells has its value only in the first row, and no guess in the others', async () => {
    const { rows } = await readXlsx({
      rows: [
        ['Data', 'Descrizione', 'Importo'],
        [cell(46357, 'date'), 'BAR', 1],
        [null, 'BAR', 2],
      ],
      after: '<mergeCells count="1"><mergeCell ref="A2:A3"/></mergeCells>',
    });
    expect(outcomes(rows)).toEqual([100, 'VALUE_MISSING date']);
  });

  it('in a file read with a wrong format never becomes an amount (hucre #716)', async () => {
    const { rows } = await readXlsx({
      rows: [
        ['Data', 'Descrizione', 'Importo'],
        ['01/12/2026', 'BAR', cell(1234.5, 'dollarsWithSpace')],
      ],
    });
    expect(outcomes(rows)).toEqual(['AMOUNT_NOT_A_NUMBER amount']);
  });
});

describe('the count of the rows', () => {
  it('IMP-12: 117 rows read and 3 skipped as empty, from a csv of 120', async () => {
    const lines = Array.from(
      { length: 117 },
      (_, i) => `01/12/2026;ROW ${i};-1,00`,
    );
    const result = await readCsv([
      HEADER,
      ...lines.slice(0, 50),
      ';;',
      ...lines.slice(50),
      '',
      ' ; ;',
      '',
    ]);
    expect(result.rows).toHaveLength(117);
    expect(result).toMatchObject({ emptyRows: 3, filteredRows: 0 });
    expect(result.rows.every((row) => row.type === 'CANDIDATE')).toBe(true);
  });

  it('of an xlsx leaves out those at the end, which are only formatting', async () => {
    const result = await readXlsx({
      rows: [
        ['Data', 'Descrizione', 'Importo'],
        null,
        ['01/12/2026', 'BAR', 1],
        [{ xml: 's="1">' }],
      ],
    });
    expect(result).toMatchObject({ emptyRows: 1, hasMoreSheets: false });
    expect(result.rows.map(({ line }) => line)).toEqual([3]);
  });

  it('of a file with only a header row is zero', async () => {
    expect(await readCsv([HEADER])).toEqual({
      header: ['Data', 'Descrizione', 'Importo'],
      rows: [],
      emptyRows: 0,
      filteredRows: 0,
      hasMoreSheets: false,
    });
  });
});

describe('the filter of the template', () => {
  const header = `Prodotto;${HEADER}`;
  const filtered = template(
    {},
    { filter: { column: 'Prodotto', value: 'conto' } },
  );

  it('keeps the rows of one account, ignoring case, and counts the others', async () => {
    const result = await readCsv(
      [
        header,
        'Conto;01/12/2026;A;1',
        'Deposito;not a date;B;x',
        'CONTO;02/12/2026;C;2',
        ';03/12/2026;D;3',
        ';;;',
      ],
      filtered,
    );
    expect(outcomes(result.rows)).toEqual([100, 200]);
    expect(result).toMatchObject({ filteredRows: 2, emptyRows: 1 });
  });

  it('does not leave out a row whose cells are out of place, nor one it cannot tell', async () => {
    const csv = await readCsv([header, 'x;Deposito;01/12/2026;B;1'], filtered);
    expect(outcomes(csv.rows)).toEqual(['CELL_COUNT -']);
    const book = await readXlsx(
      {
        rows: [
          ['Prodotto', 'Data', 'Descrizione', 'Importo'],
          [{ xml: 't="e"><v>#N/A</v>' }, '01/12/2026', 'A', 1],
        ],
      },
      filtered,
    );
    expect(outcomes(book.rows)).toEqual(['CELL_UNREADABLE -']);
    expect(book.filteredRows).toBe(0);
  });
});

describe('the sign of an amount', () => {
  it.each([
    ['SIGNED', ',', ['-1,20', '1,20', '0,00'], [-120, 120, 0]],
    ['SIGNED', '.', ['-1.20', '1.20', '0.00'], [-120, 120, 0]],
    ['SIGNED_FLIPPED', ',', ['-1,20', '1,20', '0,00'], [120, -120, 0]],
    ['SIGNED_FLIPPED', '.', ['-1.20', '1.20', '0.00'], [120, -120, 0]],
  ] as const)(
    '%s with "%s" gives exact cents',
    async (signConvention, decimalSeparator, amounts, cents) => {
      const { rows } = await readCsv(
        [HEADER, ...amounts.map((amount) => `01/12/2026;A;${amount}`)],
        template({}, { signConvention, decimalSeparator }),
      );
      expect(outcomes(rows)).toEqual(cents);
    },
  );

  it.each([
    [',', '1.500,00', '-41,50'],
    [',', '1500,00', '41,50'],
    ['.', '1,500.00', '-41.50'],
    ['.', '1500.00', '41.50'],
  ] as const)(
    'IN_OUT with "%s" takes money out from %s and %s, whatever its sign',
    async (decimalSeparator, moneyIn, moneyOut) => {
      const zero = `0${decimalSeparator}00`;
      const { rows } = await readCsv(
        [
          IN_OUT_HEADER,
          `01/12/2026;A;${moneyIn};`,
          `01/12/2026;B;;${moneyOut}`,
          `01/12/2026;C;${zero};${moneyOut}`,
        ],
        { ...IN_OUT, decimalSeparator },
      );
      expect(outcomes(rows)).toEqual([150000, -4150, -4150]);
    },
  );

  it('IN_OUT: two amounts, none, or a negative one in the in column are errors', async () => {
    const { rows } = await readCsv(
      [
        IN_OUT_HEADER,
        '01/12/2026;A;1;1',
        '01/12/2026;B;;',
        '01/12/2026;C;0;0,00',
        '01/12/2026;D;-1;',
        '01/12/2026;E;x;1',
      ],
      IN_OUT,
    );
    expect(outcomes(rows)).toEqual([
      'IN_AND_OUT -',
      'NO_IN_NOR_OUT -',
      'NO_IN_NOR_OUT -',
      'IN_NEGATIVE in',
      'AMOUNT_NOT_A_NUMBER in',
    ]);
  });

  it('IN_OUT: with both signs in the out column, the less frequent one is an error', async () => {
    const out = (amounts: string[]) =>
      readCsv(
        [IN_OUT_HEADER, ...amounts.map((a) => `01/12/2026;A;;${a}`)],
        IN_OUT,
      ).then(({ rows }) => outcomes(rows));
    const unusual = 'OUT_SIGN_UNUSUAL out';
    // A row whose cells are out of place says nothing of the signs.
    expect(await out(['5', '-6', '-7;x', '-8;x'])).toEqual([
      unusual,
      unusual,
      'CELL_COUNT -',
      'CELL_COUNT -',
    ]);
    expect(await out(['-1', '-2', '3'])).toEqual([-100, -200, unusual]);
    expect(await out(['1', '2', '-3'])).toEqual([-100, -200, unusual]);
    expect(await out(['1', '-2'])).toEqual([unusual, unusual]);
  });

  it('IN_OUT: the signs are counted after the filter', async () => {
    const { rows } = await readCsv(
      [
        `Prodotto;${IN_OUT_HEADER}`,
        'Conto;01/12/2026;A;;1',
        'Deposito;01/12/2026;B;;-1',
        'Deposito;01/12/2026;C;;-1',
      ],
      {
        ...IN_OUT,
        columns: {
          ...IN_OUT.columns,
          filter: { column: 'Prodotto', value: 'Conto' },
        } as ImportColumns,
      },
    );
    expect(outcomes(rows)).toEqual([-100]);
  });
});

describe('the fee and the currency', () => {
  const header = `${HEADER};Commissione;Valuta`;
  const t = template({ fee: 'Commissione', currency: 'Valuta' });

  it('subtracts the fee from the amount, in and out', async () => {
    const { rows } = await readCsv(
      [
        header,
        '01/12/2026;A;-20,00;0,20;EUR',
        '01/12/2026;B;0,05;0,01;eur',
        '01/12/2026;C;-5,00;;EUR',
        '01/12/2026;D;-5,00;-0,20;EUR',
        '01/12/2026;E;-5,00;x;EUR',
        '01/12/2026;F;-21474836,48;0,01;EUR',
      ],
      t,
    );
    expect(outcomes(rows)).toEqual([
      -2020,
      4,
      -500,
      'FEE_NEGATIVE fee',
      'AMOUNT_NOT_A_NUMBER fee',
      'AMOUNT_OUT_OF_RANGE -',
    ]);
  });

  it('refuses a row in another currency, or in none (D-07)', async () => {
    const { rows } = await readCsv(
      [header, '01/12/2026;A;1;;PLN', '01/12/2026;B;1;;'],
      t,
    );
    expect(outcomes(rows)).toEqual([
      'CURRENCY_NOT_EUR currency',
      'VALUE_MISSING currency',
    ]);
  });
});

describe('the other fields', () => {
  it('IMP-17: the notes column fills the notes, and an empty one leaves none', async () => {
    const { rows } = await readCsv(
      [`${HEADER};Note`, '01/12/2026;A;1;Cena con Marco', '01/12/2026;B;1;'],
      template({ notes: 'Note' }),
    );
    expect(rows.map((row) => candidateOf(row).notes)).toEqual([
      'Cena con Marco',
      null,
    ]);
  });

  it('are as the bank writes them', async () => {
    const { rows } = await readCsv(
      [
        `${HEADER};Payee;Categoria;ID;Stato`,
        '01/12/2026;PAGAMENTO POS;1;Bar 2000;Ristoranti e bar;AB-1;NON CONTABILIZZATO',
      ],
      template({
        payee: 'Payee',
        bankCategory: 'Categoria',
        bankId: 'ID',
        bookingStatus: 'Stato',
      }),
    );
    expect(candidateOf(rows[0])).toMatchObject({
      payee: 'Bar 2000',
      bankCategory: 'Ristoranti e bar',
      bankId: 'AB-1',
      bookingStatus: 'NON CONTABILIZZATO',
    });
  });
});

describe('the time of a row', () => {
  it('can have its own column, empty or wrong', async () => {
    const { rows } = await readCsv(
      [
        `${HEADER};Ora`,
        '01/12/2026;A;1;10:30',
        '01/12/2026;B;1;',
        '01/12/2026;C;1;25:00',
      ],
      template({ time: 'Ora' }),
    );
    expect(candidateOf(rows[0]).time).toBe('10:30:00');
    expect(candidateOf(rows[1]).time).toBeNull();
    expect(rows[2]).toMatchObject({
      problems: [{ code: 'TIME_INVALID', field: 'time' }],
      readable: { date: '2026-12-01' },
    });
  });

  it('can be in the column of the date, and counts only if the template maps it', async () => {
    const lines = [HEADER, '01/12/2026 10:30;A;1', '32/12/2026 10:30;A;1'];
    const dateFormat = 'DD/MM/YYYY HH:mm';
    const mapped = await readCsv(
      lines,
      template({ time: 'Data' }, { dateFormat }),
    );
    expect(candidateOf(mapped.rows[0])).toMatchObject({
      date: '2026-12-01',
      time: '10:30:00',
    });
    expect(outcomes(mapped.rows)[1]).toBe('DATE_INVALID date');
    expect(mapped.rows[1]).not.toHaveProperty('readable.time');
    const unmapped = await readCsv(lines, template({}, { dateFormat }));
    expect(candidateOf(unmapped.rows[0]).time).toBeNull();
  });
});

describe('the same rows', () => {
  const t = template(
    { time: 'Data', notes: 'Note' },
    { dateFormat: 'YYYY-MM-DD HH:mm:ss' },
  );
  const header = ['Data', 'Descrizione', 'Importo', 'Note'];

  it('as xlsx and as csv give the same candidates (#190)', async () => {
    const book: (TestCell[] | null)[] = [
      header,
      [cell(46357.4375, 'dateTime'), ' Caff\u00e8 ', -86.19, 'a'],
      null,
      [cell(46358, 'date'), 'Stipendio', 3200, null],
      ['2026-12-03 09:08:07', 'Libro', '-24,90', 'b'],
    ];
    const csv = [
      header.join(';'),
      '2026-12-01 10:30:00;Caffe\u0300;-86,19;a',
      ';;;',
      '2026-12-02 00:00:00;Stipendio;3.200,00;',
      '2026-12-03 09:08:07;Libro;-24,9;b',
    ];
    const [a, b] = [await readXlsx({ rows: book }, t), await readCsv(csv, t)];
    expect(a.rows.map(candidateOf)).toEqual(b.rows.map(candidateOf));
    expect(a.rows.map(({ line }) => line)).toEqual([2, 4, 5]);
    expect(b.rows.map(({ line }) => line)).toEqual([2, 4, 5]);
    expect(a.emptyRows).toBe(b.emptyRows);
    expect(outcomes(a.rows)).toEqual([-8619, 320000, -2490]);
  });

  it('with accents of one character or of two give the same candidate and the same exact hash (#190)', async () => {
    const lines = (e: string) => [
      header.join(';'),
      `2026-12-01 10:30:00;Caff${e} Centrale;-1,20;Perch${e}`,
    ];
    const [composed, decomposed] = await Promise.all(
      ['\u00e8', 'e\u0300'].map((e) => readCsv(lines(e), t)),
    );
    const [a, b] = [composed, decomposed].map(({ rows }) =>
      candidateOf(rows[0]),
    );
    expect(a).toEqual(b);
    expect(a.description).toBe('Caff\u00e8 Centrale');
    expect(importHashOf(a, 1)).toBe(importHashOf(b, 1));
  });
});

describe('DM-1: the date and the time are those of the file', () => {
  const { TZ } = process.env;
  afterEach(() => {
    process.env.TZ = TZ;
  });

  it.each([
    ['UTC', 0],
    ['America/New_York', 300],
    ['Pacific/Auckland', -780],
  ])('with the server in %s', async (timeZone, offset) => {
    process.env.TZ = timeZone;
    expect(new Date('2026-12-01T00:00:00Z').getTimezoneOffset()).toBe(offset);
    const { rows } = await readXlsx(
      {
        rows: [
          ['Data', 'Descrizione', 'Importo'],
          [cell(46357, 'date'), 'A', 1],
          [cell(46357.999, 'dateTime'), 'B', 1],
          ['01/12/2026 00:00', 'C', 1],
          ['01/12/2026 23:59', 'D', 1],
        ],
      },
      template({ time: 'Data' }, { dateFormat: 'DD/MM/YYYY HH:mm' }),
    );
    expect(
      rows.map(candidateOf).map(({ date, time }) => `${date} ${time}`),
    ).toEqual([
      '2026-12-01 00:00:00',
      '2026-12-01 23:58:34',
      '2026-12-01 00:00:00',
      '2026-12-01 23:59:00',
    ]);
  });
});

describe('a file without a header row', () => {
  const positioned: ReadingTemplate = {
    ...template(),
    columns: {
      hasHeader: false,
      fields: { date: 1, description: 2, amount: 3, notes: 4 },
    },
    startRow: 2,
  };

  it('is read by position from its first row of data', async () => {
    const result = await readCsv(
      ['x', '01/12/2026;A;1;n', '01/12/2026;B;1'],
      positioned,
    );
    expect(result.header).toEqual([]);
    expect(outcomes(result.rows)).toEqual([100, 'CELL_COUNT -']);
  });

  it('as an xlsx can have its last column empty in every row', async () => {
    const { rows } = await readXlsx(
      { rows: [['x'], ['01/12/2026', 'A', 1], ['01/12/2026', 'B']] },
      positioned,
    );
    expect(outcomes(rows)).toEqual([100, 'VALUE_MISSING amount']);
  });
});

it('no error of a file has a text of the file or of the template', async () => {
  const secret = 'the SECRET text';
  const text = (csv: string) => new TextEncoder().encode(csv);
  const workbook = (rows: string) =>
    zip(
      partsOf({ sheets: [{ rows }] }).map((part) => ({
        ...part,
        data: String(part.data).replaceAll('Sheet1', secret),
      })),
    );
  const names = template({ notes: `Note ${secret}` });
  const positions = template(
    {},
    {
      startRow: 1,
      columns: {
        hasHeader: false,
        fields: { date: 1, description: 2, amount: 9 },
      },
    },
  );
  const files: [string, Uint8Array, string | null, ReadingTemplate][] = [
    ['QUOTE_NOT_CLOSED', text(`${secret};x\n"${secret}`), ';', names],
    ['COLUMNS_NOT_FOUND', text(`${secret};x`), ';', names],
    ['DELIMITER_MISSING', text(secret), null, names],
    ['NOT_XLSX_NOR_UTF8', text(`${secret}\u0000`), ';', names],
    [
      'COLUMN_REPEATED',
      text(`${HEADER};Note ${secret};Note ${secret}`),
      ';',
      names,
    ],
    ['COLUMN_OUT_OF_RANGE', text(`${secret};x;1`), ';', positions],
    ['UNREADABLE_XLSX', workbook(`<c>${secret}</c>`), null, names],
    [
      'UNREADABLE_XLSX',
      workbook('<row r="0"><c><v>1</v></c></row>'),
      null,
      names,
    ],
  ];
  for (const [code, bytes, delimiter, t] of files) {
    const error: unknown = await readBankFile(bytes, delimiter)
      .then((sheet) => mapBankSheet(sheet, t))
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code });
    const { stack } = error as BankFileError;
    expect(`${stack} ${JSON.stringify(error)}`).not.toContain('SECRET');
    expect(error).not.toHaveProperty('cause');
  }
});
