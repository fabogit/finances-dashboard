import type { BankFileErrorCode } from '../../../common/api-error-codes.js';
import { BankFileError } from './bank-file.errors.js';
import { MAX_FILE_CELLS, MAX_FILE_ROWS } from './bank-file.limits.js';
import { BankSheetType, cellText } from './bank-sheet.js';
import { readBankFile } from './read-bank-file.js';

const bytesOf = (text: string) => new TextEncoder().encode(text);
const BOM = [0xef, 0xbb, 0xbf];

/** The rows of a csv as the line and the texts of the cells. */
async function csvRows(text: string, delimiter = ';') {
  const { rows } = await readBankFile(bytesOf(text), delimiter);
  return rows.map(({ line, cells }) => [line, cells.map(cellText)]);
}

async function refusal(
  bytes: Uint8Array,
  delimiter: string | null = ';',
): Promise<BankFileError> {
  const error: unknown = await readBankFile(bytes, delimiter).catch(
    (e: unknown) => e,
  );
  if (error instanceof BankFileError) return error;
  throw new Error('The file was not refused', { cause: error });
}

describe('the content of a file, never its name', () => {
  it.each<[string, Uint8Array, BankFileErrorCode]>([
    ['nothing', new Uint8Array(), 'EMPTY_FILE'],
    ['only a BOM', new Uint8Array(BOM), 'EMPTY_FILE'],
    [
      'an old Excel file, or an xlsx with a password',
      new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
      'OLD_OR_PROTECTED_EXCEL',
    ],
    [
      'a csv in Windows-1252',
      new Uint8Array(Buffer.from('Data;Caffè', 'latin1')),
      'NOT_XLSX_NOR_UTF8',
    ],
    [
      'a csv in UTF-16 with a BOM',
      new Uint8Array(Buffer.from('\ufeffData;Importo', 'utf16le')),
      'NOT_XLSX_NOR_UTF8',
    ],
    [
      'a csv in UTF-16 without a BOM',
      new Uint8Array(Buffer.from('Data;Importo', 'utf16le')),
      'NOT_XLSX_NOR_UTF8',
    ],
    [
      'a zip that is not a workbook',
      new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]),
      'UNREADABLE_XLSX',
    ],
  ])('refuses %s', async (_, bytes, code) => {
    expect((await refusal(bytes)).code).toBe(code);
  });

  it('reads a csv that starts with "PK" as a csv', async () => {
    expect(await csvRows('PK;1')).toEqual([[1, ['PK', '1']]]);
  });

  it('asks for the delimiter of a csv, which an xlsx does not need', async () => {
    const { code, message } = await refusal(bytesOf('a;b'), null);
    expect(code).toBe('DELIMITER_MISSING');
    expect(message).toContain('delimiter');
  });
});

describe('a csv', () => {
  it('is the same with and without a BOM', async () => {
    const plain = bytesOf('Data;Importo\n1;2');
    const withBom = new Uint8Array([...BOM, ...plain]);
    const sheet = await readBankFile(plain, ';');
    expect(await readBankFile(withBom, ';')).toEqual(sheet);
    expect(sheet.type).toBe(BankSheetType.CSV);
    expect(sheet.hasMoreSheets).toBe(false);
  });

  it.each([
    ['\\n', '\n'],
    ['\\r\\n', '\r\n'],
    ['\\r', '\r'],
  ])('ends a row at %s, and the last one adds no row', async (_, end) => {
    expect(await csvRows(['a;b', 'c;d', ''].join(end))).toEqual([
      [1, ['a', 'b']],
      [2, ['c', 'd']],
    ]);
  });

  it('keeps the empty rows, with no cells, and the empty cells', async () => {
    expect(await csvRows('a;;b\n\n;;\n  \nc;d;')).toEqual([
      [1, ['a', '', 'b']],
      [2, []],
      [3, []],
      [4, []],
      [5, ['c', 'd', '']],
    ]);
  });

  it('reads quotes: a delimiter, a line break and a doubled quote inside', async () => {
    expect(await csvRows('"a;b";"say ""hi""";"1\r\n2"\nnext;;')).toEqual([
      [1, ['a;b', 'say "hi"', '1\n2']],
      [3, ['next', '', '']],
    ]);
  });

  it('takes a quote inside a cell that does not start with one as text', async () => {
    expect(await csvRows('BAR "DA GINO";1')).toEqual([
      [1, ['BAR "DA GINO"', '1']],
    ]);
  });

  it('gives every cell without the spaces around it and in NFC', async () => {
    expect(await csvRows('  Caffe\u0300 ;1')).toEqual([
      [1, ['Caff\u00e8', '1']],
    ]);
  });

  it.each([',', ';', '\t', '|'])(
    'reads the delimiter %j',
    async (delimiter) => {
      expect(await csvRows(['a', 'b'].join(delimiter), delimiter)).toEqual([
        [1, ['a', 'b']],
      ]);
    },
  );

  it('marks the row with text after a closed quote, and reads the next one', async () => {
    const { rows } = await readBankFile(
      bytesOf('"BAR "GINO"";-1\n"ok" ;2'),
      ';',
    );
    expect(rows.map((row) => row.isQuoteMisplaced)).toEqual([true, false]);
    expect(rows[0].cells.map(cellText)).toEqual(['BAR GINO""', '-1']);
    expect(rows[1].cells.map(cellText)).toEqual(['ok', '2']);
  });

  it('never joins two rows in silence: the joined one is marked and shows both', async () => {
    const { rows } = await readBankFile(bytesOf('h;h\n"x;1\n"y";2'), ';');
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ line: 2, isQuoteMisplaced: true });
    expect(rows[1].cells.map(cellText)).toEqual(['x;1\ny"', '2']);
  });

  it('refuses a quote never closed, naming the line that opens it', async () => {
    const error = await refusal(bytesOf('a;b\n"1\n2";c\nd;"e\nf;g'));
    expect(error).toMatchObject({ code: 'QUOTE_NOT_CLOSED', line: 4 });
    expect(error.message).toContain('line 4');
  });

  it(`reads ${MAX_FILE_ROWS} rows, the empty ones included, and refuses one more`, async () => {
    const full = 'a;b\n' + '\n'.repeat(MAX_FILE_ROWS - 2) + 'c;d\n';
    expect(await csvRows(full)).toHaveLength(MAX_FILE_ROWS);
    expect((await refusal(bytesOf(full + 'e;f'))).code).toBe('TOO_MANY_ROWS');
  });

  it('stops at the limits, before what comes after them', async () => {
    const rows = 'a\n'.repeat(MAX_FILE_ROWS + 1) + '"never closed';
    expect((await refusal(bytesOf(rows))).code).toBe('TOO_MANY_ROWS');
    const cells = ';'.repeat(MAX_FILE_CELLS) + '\n"never closed';
    expect((await refusal(bytesOf(cells))).code).toBe('TOO_MANY_CELLS');
  });
});
