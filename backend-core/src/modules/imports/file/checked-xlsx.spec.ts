import { inflateRawSync } from 'node:zlib';
import {
  partsOf,
  rowsXml,
  xlsx,
  zip,
  type ZipPart,
} from '../../../../test/support/xlsx.js';
import { BankFileError } from './bank-file.errors.js';
import { MAX_DECOMPRESSED_BYTES } from './bank-file.limits.js';
import { readBankFile } from './read-bank-file.js';
import { checkedXlsx } from './checked-xlsx.js';

// Real, and observed: what a part can grow to is told by its limit, where a
// threshold on the memory of the process would fail at random (testing.md).
vi.mock('node:zlib', { spy: true });

const ROWS = [['Data', 'Importo']];
const SHEET = 'xl/worksheets/sheet1.xml';

/** Far more than a check that does not decompress needs, on a busy machine. */
const BOUNDED_MS = 10_000;

/** A valid workbook with one of its parts changed. */
function withPart(
  name: string,
  change: (part: ZipPart) => Partial<ZipPart>,
): Uint8Array {
  return zip(
    partsOf({ sheets: [{ rows: ROWS }] }).map((part) =>
      part.name === name ? { ...part, ...change(part) } : part,
    ),
  );
}

const withSheet = (data: string): Uint8Array =>
  withPart(SHEET, () => ({ data }));

function codeOf(bytes: Uint8Array): string | null {
  try {
    checkedXlsx(bytes);
    return null;
  } catch (error) {
    if (error instanceof BankFileError) return error.code;
    throw error;
  }
}

/** The first row of a file that hucre reads as we do. */
async function firstRow(bytes: Uint8Array) {
  return (await readBankFile(bytes, null)).rows[0].cells;
}

describe('an xlsx that passes the check is read', () => {
  const text = (value: string) => ({ type: 'TEXT', text: value });

  it.each<[string, Uint8Array]>([
    ['an ordinary one', xlsx({ sheets: [{ rows: ROWS }] })],
    [
      'its tags have a prefix, and a line break follows them',
      withSheet(
        `<x:worksheet xmlns:x="a"><x:sheetData>${rowsXml(ROWS).replaceAll(/<(\/?)/g, '<$1x:')}</x:sheetData></x:worksheet>\n`,
      ),
    ],
    [
      'the directory has the sizes in ZIP64 fields',
      zip(
        partsOf({ sheets: [{ rows: ROWS }] }).map((part) => ({
          ...part,
          isZip64: true,
        })),
      ),
    ],
    [
      'its parts are not compressed',
      zip(
        partsOf({ sheets: [{ rows: ROWS }] }).map((part) => ({
          ...part,
          method: 0,
        })),
      ),
    ],
    [
      'bytes follow the archive',
      new Uint8Array([...xlsx({ sheets: [{ rows: ROWS }] }), 1, 2, 3]),
    ],
  ])('%s', async (_, bytes) => {
    expect(codeOf(bytes)).toBeNull();
    expect(await firstRow(bytes)).toEqual([text('Data'), text('Importo')]);
  });
});

describe('an archive that hucre would read in another way, or in part', () => {
  it.each<[string, Uint8Array]>([
    ['a part that is not the one written', withPart(SHEET, () => ({ crc: 1 }))],
    ['an encrypted part', withPart(SHEET, () => ({ isEncrypted: true }))],
    ['an unknown compression', withPart(SHEET, () => ({ method: 12 }))],
    [
      'a compressed size of 0, with the true one beside the part',
      withPart(SHEET, () => ({
        declaredCompressedSize: 0,
        declaredSize: 0,
        method: 0,
        crc: 0,
      })),
    ],
    [
      'two parts with one name',
      zip([
        ...partsOf({ sheets: [{ rows: ROWS }] }),
        { name: SHEET, data: '<worksheet></worksheet>' },
      ]),
    ],
    ['a sheet cut short', withSheet(`<worksheet><sheetData>${rowsXml(ROWS)}`)],
    [
      'a sheet cut short, in a part with another name and a prefix',
      zip([
        ...partsOf({ sheets: [{ rows: ROWS }] }),
        { name: 'xl/other.xml', data: '<é:worksheet><é:sheetData>' },
      ]),
    ],
    [
      'an entry of the directory that goes past the end of the file',
      (() => {
        const bytes = zip([
          ...partsOf({ sheets: [{ rows: ROWS }] }),
          { name: 'x', data: '' },
        ]);
        // The length of the comment of the last entry.
        bytes.fill(0xff, bytes.length - 37, bytes.length - 35);
        return bytes;
      })(),
    ],
    ['an archive cut short', xlsx({ sheets: [{ rows: ROWS }] }).slice(0, -30)],
    [
      'an archive of ZIP64',
      (() => {
        const bytes = xlsx({ sheets: [{ rows: ROWS }] });
        // The offset of the directory, in the last record of the file.
        bytes.fill(0xff, bytes.length - 6, bytes.length - 2);
        return bytes;
      })(),
    ],
  ])('%s is refused', (_, bytes) => {
    expect(codeOf(bytes)).toBe('UNREADABLE_XLSX');
  });
});

describe('a small file that expands (#190)', () => {
  const huge = Buffer.alloc(200 * 1024 * 1024, ' ');
  const bomb = (declaredSize?: number): Uint8Array =>
    zip([
      ...partsOf({ sheets: [{ rows: ROWS }] }),
      { name: 'xl/sharedStrings.xml', data: huge, declaredSize },
    ]);

  it.each<[string, number | undefined, string]>([
    ['its true size', undefined, 'FILE_TOO_LARGE_INSIDE'],
    ['a size that is false', 1000, 'UNREADABLE_XLSX'],
    ['no size', 0, 'UNREADABLE_XLSX'],
  ])(
    'is refused without decompressing it, with %s declared',
    async (_, declaredSize, code) => {
      const bytes = bomb(declaredSize);
      expect(bytes.length).toBeLessThan(500 * 1024);
      vi.mocked(inflateRawSync).mockClear();
      const start = performance.now();
      await expect(readBankFile(bytes, null)).rejects.toMatchObject({ code });
      expect(performance.now() - start).toBeLessThan(BOUNDED_MS);
      const limits = vi
        .mocked(inflateRawSync)
        .mock.calls.map(([, options]) => options?.maxOutputLength ?? Infinity);
      expect(limits.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(
        MAX_DECOMPRESSED_BYTES,
      );
    },
  );

  it('is refused when only its parts together pass the limit', () => {
    const half = Buffer.alloc(MAX_DECOMPRESSED_BYTES / 2, ' ');
    const bytes = zip([
      ...partsOf({ sheets: [{ rows: ROWS }] }),
      { name: 'xl/externalLinks/externalLink1.xml', data: half },
      { name: 'xl/externalLinks/externalLink2.xml', data: half },
    ]);
    expect(codeOf(bytes)).toBe('FILE_TOO_LARGE_INSIDE');
  });
});

describe('the cells of a sheet', () => {
  /** Rows with one empty cell in the last column of Excel. */
  const lastColumn = (rows: number, attributes = '') =>
    Array.from(
      { length: rows },
      (_, i) => `<row r="${i + 1}"><c r="XFD${i + 1}"${attributes}/></row>`,
    ).join('');

  it('are counted with those that a row skips, before hucre makes a place for them', async () => {
    expect(codeOf(xlsx({ sheets: [{ rows: lastColumn(15) }] }))).toBeNull();
    expect(codeOf(xlsx({ sheets: [{ rows: lastColumn(16) }] }))).toBe(
      'TOO_MANY_CELLS',
    );
    // A ">" inside an attribute does not end the tag.
    const hidden = xlsx({ sheets: [{ rows: lastColumn(16, ' s=">"') }] });
    expect(codeOf(hidden)).toBe('TOO_MANY_CELLS');
    const start = performance.now();
    const hostile = xlsx({ sheets: [{ rows: lastColumn(250_000) }] });
    await expect(readBankFile(hostile, null)).rejects.toMatchObject({
      code: 'TOO_MANY_CELLS',
    });
    expect(performance.now() - start).toBeLessThan(BOUNDED_MS);
  });

  it('can be as many as the limit, and not one more', () => {
    // 15 rows of 16,384 cells and one of 4,240, which ends at the column FGB.
    const last = (cells: string) => `<row r="16"><c r="FGB16"/>${cells}</row>`;
    const count = (rows: string) => codeOf(xlsx({ sheets: [{ rows }] }));
    expect(count(lastColumn(15) + last(''))).toBeNull();
    expect(count(lastColumn(15) + last('<c/>'))).toBe('TOO_MANY_CELLS');
  });

  it('can have no reference: each is then after the last one', () => {
    const row = `<row>${'<c/>'.repeat(100)}</row>`;
    expect(codeOf(xlsx({ sheets: [{ rows: row }] }))).toBeNull();
  });

  it.each([
    ['a column that Excel does not have', '<c r="AAAA1"/>'],
    ['two references', '<c r="A1" r="XFD1"/>'],
    ['a reference in lower case', '<c r="xfd1"/>'],
    ['a reference written with entities', '<c r="&#88;FD1"/>'],
    ['an attribute that hides the tag', '<c s="<" r="XFD1"/>'],
  ])('are refused with %s', (_, cells) => {
    const rows = `<row r="1">${cells}</row>`;
    expect(codeOf(xlsx({ sheets: [{ rows }] }))).toBe('UNREADABLE_XLSX');
  });
});

describe('the sheets with data', () => {
  it('are counted, whatever their number and order', () => {
    const count = (...sheets: (string[][] | string)[]) =>
      checkedXlsx(xlsx({ sheets: sheets.map((rows) => ({ rows })) }))
        .sheetsWithData;
    expect(count(ROWS)).toBe(1);
    expect(count(ROWS, [])).toBe(1);
    expect(count(ROWS, '<row r="1"><c r="A1" s="1"/></row>')).toBe(1);
    expect(count([], [], ROWS)).toBe(1);
    expect(count(ROWS, [], ROWS)).toBe(2);
  });
});
