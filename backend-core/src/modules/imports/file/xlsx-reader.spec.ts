import {
  cell,
  partsOf,
  rowsXml,
  sharedCell,
  type TestWorkbook,
  xlsx,
  zip,
} from '../../../../test/support/xlsx.js';
import { BankFileError } from './bank-file.errors.js';
import { MAX_FILE_ROWS } from './bank-file.limits.js';
import { cellText, isTimeOnly } from './bank-sheet.js';
import { readXlsxSheet } from './xlsx-reader.js';

const read = (workbook: TestWorkbook) => readXlsxSheet(xlsx(workbook));

/** The cells of the only sheet, as type and text. */
async function cellsOf(rows: TestWorkbook['sheets'][number]['rows']) {
  const sheet = await read({ sheets: [{ rows }] });
  return sheet.rows.map(({ cells }) =>
    cells.map((c) => `${c.type} ${cellText(c)}`.trim()),
  );
}

describe('the rows of an xlsx', () => {
  it('reads to the end a sheet that declares fewer rows than it has (#190)', async () => {
    const rows = Array.from({ length: 40 }, (_, i) => [`row ${i + 1}`, i]);
    const sheet = await read({
      sheets: [{ rows, before: '<dimension ref="A1:H3"/>' }],
    });
    expect(sheet.rows).toHaveLength(40);
    expect(sheet.rows[39]).toMatchObject({ line: 40 });
  });

  it('gives each row the number that Excel shows, with the empty ones between, not after', async () => {
    const sheet = await read({
      sheets: [
        { rows: [['a'], null, [null, cell(0, 'date')], ['b'], null, null] },
      ],
    });
    expect(sheet.rows.map(({ line, cells }) => [line, cells.length])).toEqual([
      [1, 1],
      [2, 0],
      [3, 2],
      [4, 1],
    ]);
    const formatOnly = '<row r="1"><c r="A1"><v>1</v></c></row>';
    const { rows } = await read({
      sheets: [
        { rows: formatOnly + '<row r="2"><c r="A2" s="1"/></row>'.repeat(3) },
      ],
    });
    expect(rows).toHaveLength(1);
  });

  it('reads the texts in every form they are written, and the hidden rows', async () => {
    const sheet = await read({
      sharedStrings: ['shared', ' Caffe\u0300 '],
      sheets: [
        {
          rows:
            '<row r="1" hidden="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c>' +
            '<c r="C1" t="inlineStr"><is><t>inline</t></is></c><c r="D1" t="str"><v>plain</v></c>' +
            '<c r="E1" t="inlineStr"><is><r><t>two </t></r><r><rPr><b/></rPr><t>styles</t></r></is></c>' +
            '<c r="F1" t="b"><v>1</v></c></row>',
        },
      ],
    });
    expect(sheet.rows[0].cells.map(cellText)).toEqual([
      'shared',
      'Caff\u00e8',
      'inline',
      'plain',
      'two styles',
      'TRUE',
    ]);
  });

  it('reads the saved result of a formula; with none, or an error, the cell is unreadable', async () => {
    expect(
      await cellsOf([
        [
          { xml: '><f>1+1</f><v>2</v>' },
          { xml: 't="str"><f>"a"</f><v>a</v>' },
          { xml: '><f>1+1</f>' },
          { xml: 't="e"><f>1/0</f><v>#DIV/0!</v>' },
          { xml: 't="e"><v>#N/A</v>' },
        ],
      ]),
    ).toEqual([
      [
        'NUMBER 2',
        'TEXT a',
        'UNREADABLE',
        'UNREADABLE #DIV/0!',
        'UNREADABLE #N/A',
      ],
    ]);
  });

  it('marks a text with a NUL or half of a character as unreadable', async () => {
    expect(await cellsOf([['a_x0000_b', 'a_xD800_b', 'a_x0041_b']])).toEqual([
      ['UNREADABLE a\ufffdb', 'UNREADABLE a\ufffdb', 'TEXT aAb'],
    ]);
  });

  it('leaves the value of merged cells in the first one', async () => {
    const sheet = await read({
      sheets: [
        {
          rows: [
            ['merged', 1],
            [null, 2],
          ],
          after: '<mergeCells count="1"><mergeCell ref="A1:A2"/></mergeCells>',
        },
      ],
    });
    expect(sheet.rows[1].cells.map(cellText)).toEqual(['', '2']);
  });

  it.each([
    [false, 46357],
    [true, 46357 - 1462],
  ])(
    'reads the dates that count from 1900, or from 1904 (%s)',
    async (is1904, day) => {
      const { rows } = await read({
        is1904,
        sheets: [
          { rows: [[cell(day, 'date'), cell(day + 0.4375, 'dateTime')]] },
        ],
      });
      expect(rows[0].cells.map(cellText)).toEqual([
        '2026-12-01',
        '2026-12-01 10:30:00',
      ]);
    },
  );
});

describe('the values of an xlsx that hucre would read as others', () => {
  const codeOf = (xml: string) =>
    read({ sheets: [{ rows: [[{ xml }]] }] }).then(
      () => null,
      (error: unknown) => (error instanceof BankFileError ? error.code : error),
    );

  it.each([
    ['a space, which would be 0', '><v> </v>'],
    ['a space as an entity', '><v>&#32;</v>'],
    ['a number of another base', 't="n"><v>0x10</v>'],
    ['a day that does not exist', 't="d"><v>2026-02-31</v>'],
    ['a time of another zone', 't="d"><v>2026-12-01T00:30:00+02:00</v>'],
    ['the same as an entity', 't="d"><v>2026-12-01T00:30:00&#43;02:00</v>'],
  ])('are refused: %s', async (_, xml) => {
    expect(await codeOf(xml)).toBe('UNREADABLE_XLSX');
  });

  it('reads the numbers and the dates in every form of the format', async () => {
    expect(
      await cellsOf([
        [
          { xml: '><v>-1.5E2</v>' },
          { xml: '><v> 12.30 </v>' },
          { xml: '><v>.5</v>' },
          { xml: '><v></v>' },
          { xml: 't="d"><v>2026-12-01</v>' },
          { xml: 't="d"><v>2026-12-01T10:30:00Z</v>' },
          { xml: 't="str"><v> </v>' },
        ],
      ]),
    ).toEqual([
      [
        'NUMBER -150',
        'NUMBER 12.3',
        'NUMBER 0.5',
        'EMPTY',
        'DATE 2026-12-01',
        'DATE 2026-12-01 10:30:00',
        'EMPTY',
      ],
    ]);
  });

  it.each([false, true])(
    'reads a time with no day as a time, in a file that counts from 1904 too (%s)',
    async (is1904) => {
      const { rows } = await read({
        is1904,
        sheets: [{ rows: [[cell(0.4375, 'time')]] }],
      });
      const [time] = rows[0].cells;
      expect(cellText(time)).toBe('10:30:00');
      expect(time.type === 'DATE' && isTimeOnly(time.value)).toBe(true);
    },
  );

  it('knows a file that counts from 1904 in both ways of writing it', async () => {
    const parts = partsOf({
      is1904: true,
      sheets: [{ rows: [[cell(0.4375, 'time')]] }],
    }).map((part) => ({
      ...part,
      // Excel adds a second element with that name among its extensions.
      data: String(part.data)
        .replace('date1904="1"', 'date1904="true"')
        .replace(
          '</workbook>',
          '<extLst><ext><x15:workbookPr chartTrackingRefBase="1"/></ext></extLst></workbook>',
        ),
    }));
    const { rows } = await readXlsxSheet(zip(parts));
    expect(cellText(rows[0].cells[0])).toBe('10:30:00');
  });

  it('gives a line break the same form as a csv', async () => {
    expect(await cellsOf([['due\r\nrighe&#13;fine']])).toEqual([
      ['TEXT due\nrighe&#13;fine'],
    ]);
    expect(
      await cellsOf([[{ xml: 't="str"><v>due&#13;&#10;righe&#13;fine</v>' }]]),
    ).toEqual([['TEXT due\nrighe\nfine']]);
  });
});

describe('the sheets of an xlsx', () => {
  const [first, second] = [[['first']], [['second']]];

  it('reads the first one, even if it is hidden, and says whether another has data', async () => {
    const both = await read({
      sheets: [{ rows: first, isHidden: true }, { rows: second }],
    });
    expect(both.rows[0].cells.map(cellText)).toEqual(['first']);
    expect(both.hasMoreSheets).toBe(true);
    const emptySecond = await read({ sheets: [{ rows: first }, { rows: [] }] });
    expect(emptySecond.hasMoreSheets).toBe(false);
    const emptyFirst = await read({ sheets: [{ rows: [] }, { rows: second }] });
    expect(emptyFirst).toMatchObject({ rows: [], hasMoreSheets: true });
    const formula = [[{ xml: '><f>1+1</f>' }]];
    const twoWithData = await read({
      sheets: [{ rows: formula }, { rows: second }],
    });
    expect(twoWithData.hasMoreSheets).toBe(true);
    const blankSecond = await read({
      sheets: [{ rows: first }, { rows: [[' ']] }],
    });
    expect(blankSecond.hasMoreSheets).toBe(false);
  });
});

describe('the limits of an xlsx', () => {
  const codeOf = (rows: string) =>
    read({ sheets: [{ rows }] }).then(
      () => null,
      (error: unknown) => (error instanceof BankFileError ? error.code : error),
    );

  it(`reads ${MAX_FILE_ROWS} rows and refuses one more`, async () => {
    const row = (n: number) => `<row r="${n}"><c r="A${n}"><v>1</v></c></row>`;
    expect(await codeOf(row(MAX_FILE_ROWS))).toBeNull();
    expect(await codeOf(row(MAX_FILE_ROWS + 1))).toBe('TOO_MANY_ROWS');
  });

  it('refuses rows that are not in order, whose numbers mean nothing', async () => {
    const row = (n: number | string) =>
      `<row r="${n}"><c r="A1"><v>1</v></c></row>`;
    expect(await codeOf(row(2) + row(1))).toBe('UNREADABLE_XLSX');
    expect(await codeOf(row(1) + row(1))).toBe('UNREADABLE_XLSX');
    expect(await codeOf(row('one'))).toBe('UNREADABLE_XLSX');
  });
});

describe('the known defects of hucre 1.4.0', () => {
  it('#716: a currency format with a space and a D makes a date of a number', async () => {
    expect(await cellsOf([[cell(1234.5, 'dollarsWithSpace')]])).toEqual([
      ['DATE 1903-05-18 12:00:00'],
    ]);
    expect(await cellsOf([[cell(1234.5, 'eurosWithSpace')]])).toEqual([
      ['NUMBER 1234.5'],
    ]);
  });

  it('#720: shared strings in a part named in another case come empty', async () => {
    const sheet = await read({
      sharedStrings: ['Data'],
      sharedStringsPart: 'SharedStrings.xml',
      sheets: [{ rows: [[sharedCell(0), 1]] }],
    });
    expect(sheet.rows[0].cells.map(cellText)).toEqual(['', '1']);
  });

  it('its errors are not passed on, since they have the name of the sheet', async () => {
    const parts = partsOf({ sheets: [{ rows: [['a']] }] }).filter(
      ({ name }) => name !== 'xl/worksheets/sheet1.xml',
    );
    const error: unknown = await readXlsxSheet(zip(parts)).catch(
      (e: unknown) => e,
    );
    expect(error).toMatchObject({ code: 'UNREADABLE_XLSX' });
    expect(error).not.toHaveProperty('cause');
    expect((error as Error).message).not.toContain('Sheet1');
  });
});

it('writes the rows of the tests as Excel does', () => {
  expect(rowsXml([['a&b'], null, [1]])).toBe(
    '<row r="1"><c r="A1" t="inlineStr"><is><t xml:space="preserve">a&amp;b</t></is></c></row><row r="3"><c r="A3" ><v>1</v></c></row>',
  );
});
