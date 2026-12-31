import {
  cell,
  partsOf,
  rowsXml,
  xlsx,
  zip,
  type ZipPart,
} from '../../../../test/support/xlsx.js';
import { BankFileError } from './bank-file.errors.js';
import { readBankFile } from './read-bank-file.js';

/*
 * Small files made to keep the core busy, to fill its memory, or to be read
 * otherwise than they were checked. The time is far more than each one needs,
 * so that a busy machine passes, and far less than each one took.
 */
const BOUNDED_MS = 5_000;

const ROWS = [['Data', 'Importo']];
const SHEET = 'xl/worksheets/sheet1.xml';
const STYLES = 'xl/styles.xml';

const withPart = (name: string, data: string): Uint8Array =>
  zip(
    partsOf({ sheets: [{ rows: ROWS }] }).map((part) =>
      part.name === name ? { ...part, data } : part,
    ),
  );

const withRows = (rows: string, sharedStrings?: string[]): Uint8Array =>
  xlsx({ sharedStrings, sheets: [{ rows }] });

const columnName = (index: number): string =>
  index < 26
    ? String.fromCharCode(65 + index)
    : columnName(Math.floor(index / 26) - 1) + columnName(index % 26);

/** The code of the refusal, or the number of rows, within the time. */
async function outcomeOf(
  bytes: Uint8Array,
  delimiter: string | null = null,
): Promise<string | number> {
  const start = performance.now();
  const outcome = await readBankFile(bytes, delimiter).then(
    ({ rows }) => rows.length,
    (error: unknown) => {
      if (error instanceof BankFileError) return error.code;
      throw error;
    },
  );
  expect(performance.now() - start).toBeLessThan(BOUNDED_MS);
  return outcome;
}

describe('the cells of an xlsx', () => {
  it('are counted in each row, also when each one starts after the last cell of the one before', async () => {
    const stairs = Array.from(
      { length: 2000 },
      (_, i) => `<row><c r="${columnName(i)}1"/></row>`,
    ).join('');
    expect(await outcomeOf(withRows(stairs))).toBe('TOO_MANY_CELLS');
  });

  it.each([
    ['a tag with an empty prefix', '<row><:c r="XFD1"/></row>'],
    ['a row inside a row', '<row><c r="A1"/><row></row></row>'],
    ['a cell inside a cell', '<row><c r="A1"><c r="B1"/></c></row>'],
    ['a cell outside a row', '<c r="A1"/>'],
    ['an element inside a value', '<row><c><v>1<x>2</x></v></c></row>'],
    ['rows inside the rows', '<row><c><v>1</v></c><sheetData/></row>'],
    ['two cells in one place', '<row><c r="A1"/><c r="A1"/></row>'],
    ['cells out of order', '<row><c r="B1"/><c r="A1"/></row>'],
    ['an attribute with no quotes', '<row><c r=A1/></row>'],
    ['a tag closed by another one', '<row><c r="A1"></row></c>'],
    [
      'a tag whose name ends with a space that is not of XML',
      '<row><c><v>1</v></c><row\u00a0></row\u00a0><c><v>2</v></c></row>',
    ],
    ['a value that is not directly in it', '<row><c><x><v>8</v></x></c></row>'],
    ['two values', '<row><c><v>1</v><v>2</v></c></row>'],
    ['a type that does not exist', '<row><c t=""><v>1</v></c></row>'],
    ['a type written as an entity', '<row><c t="&#110;"><v> </v></c></row>'],
    ['a text beside its type', '<row><c><is><t>lost</t></is></c></row>'],
    ['a value beside a text', '<row><c t="inlineStr"><v>lost</v></c></row>'],
    [
      'a text in two forms',
      '<row><c t="inlineStr"><is><t>lost</t><r><t>a</t></r></is></c></row>',
    ],
    [
      'the pronunciation of a text, which would be joined to it',
      '<row><c t="inlineStr"><is><t>a</t><rPh><t>b</t></rPh></is></c></row>',
    ],
    ['a logical value that is not one', '<row><c t="b"><v>yes</v></c></row>'],
    ['a row with half a number', '<row r="1.5"><c><v>1</v></c></row>'],
    [
      'a row with a number of another base',
      '<row r="0x3"><c><v>1</v></c></row>',
    ],
  ])('are refused with %s', async (_, rows) => {
    expect(await outcomeOf(withRows(rows))).toBe('UNREADABLE_XLSX');
  });
});

describe('the shared texts of an xlsx', () => {
  it.each(['1', ' ', '0x0', '-1', '0.5'])(
    'are refused with a cell that names one that is not there: %j',
    async (index) => {
      const rows = `<row><c t="s"><v>${index}</v></c></row>`;
      expect(await outcomeOf(withRows(rows, ['only']))).toBe('UNREADABLE_XLSX');
    },
  );

  it('are not looked for when the cell names none', async () => {
    const rows = '<row><c t="s"/><c t="s"><v></v></c><c><v>1</v></c></row>';
    const { rows: read } = await readBankFile(withRows(rows, ['only']), null);
    expect(read[0].cells.map(({ type }) => type)).toEqual([
      'EMPTY',
      'EMPTY',
      'NUMBER',
    ]);
  });
});

describe('a text repeated by many cells', () => {
  const cells = (count: number) =>
    `<row>${'<c t="s"><v>0</v></c>'.repeat(count)}</row>`;

  it.each([
    ['plain', 'x'.repeat(1_000_000)],
    ['with its accents apart', 'e\u0300'.repeat(500_000)],
  ])('counts as many times as it is written, %s', async (_, text) => {
    expect(await outcomeOf(withRows(cells(400), [text]))).toBe(
      'FILE_TOO_LARGE_INSIDE',
    );
  });

  it('is read when the texts together are within the limit', async () => {
    expect(await outcomeOf(withRows(cells(9), ['x'.repeat(1_000_000)]))).toBe(
      1,
    );
  });
});

describe('a text with a long run of accents', () => {
  const run = 'a' + '\u0301\u0316'.repeat(200_000);

  it('is unreadable, in a csv and in an xlsx, instead of being sorted for minutes', async () => {
    const start = performance.now();
    const csv = await readBankFile(new TextEncoder().encode(`${run};b`), ';');
    const sheet = await readBankFile(
      xlsx({ sheets: [{ rows: [[run]] }] }),
      null,
    );
    expect(performance.now() - start).toBeLessThan(BOUNDED_MS);
    const unreadable = { type: 'UNREADABLE', text: 'a\ufffd' };
    expect(csv.rows[0].cells[0]).toEqual(unreadable);
    expect(sheet.rows[0].cells[0]).toEqual(unreadable);
  });

  it('is read up to the 30 that Unicode expects of a real text', async () => {
    const text = 'a' + '\u0316'.repeat(30);
    const { rows } = await readBankFile(new TextEncoder().encode(text), ';');
    expect(rows[0].cells[0]).toEqual({ type: 'TEXT', text });
  });
});

describe('the markup of an xlsx', () => {
  it.each([
    ['one attribute of 9 MB', `<sheetPr x="${'x'.repeat(9_000_000)}"/>`],
    ['a comment of 9 MB', `<!--${'x'.repeat(9_000_000)}-->`],
    ['a tag never closed', `<sheetPr ${'x '.repeat(4_000_000)}`],
  ])('is refused with %s', async (_, before) => {
    const bytes = xlsx({ sheets: [{ rows: ROWS, before }] });
    expect(await outcomeOf(bytes)).toBe('UNREADABLE_XLSX');
  });

  it('takes a time that does not grow with the depth of its elements', async () => {
    const deep = 100_000;
    const rows = `${'<a>'.repeat(deep)}${'x<a/>'.repeat(deep)}${'</a>'.repeat(deep)}`;
    expect(await outcomeOf(withRows(rows))).toBe(0);
  });

  it('is refused when it is not in UTF-8, as a csv is', async () => {
    const parts = partsOf({ sheets: [{ rows: [['Caff\u00e8']] }] });
    const latin1 = parts.map((part) => ({
      ...part,
      data: Buffer.from(String(part.data), 'latin1'),
    }));
    expect(await outcomeOf(zip(latin1))).toBe('UNREADABLE_XLSX');
  });

  it('is refused with a format of a number longer than those of Excel, which is read again at every cell', async () => {
    const withFormat = (format: string) =>
      withPart(
        STYLES,
        `<styleSheet><numFmts><numFmt numFmtId="200" formatCode="${format}"/></numFmts><cellXfs><xf numFmtId="200"/></cellXfs></styleSheet>`,
      );
    expect(await outcomeOf(withFormat('0'.repeat(255)))).toBe(1);
    expect(await outcomeOf(withFormat('\u5186'.repeat(255)))).toBe(1);
    expect(await outcomeOf(withFormat('0'.repeat(500)))).toBe(
      'UNREADABLE_XLSX',
    );
  });

  it.each([
    ['two roots', '<worksheet/><worksheet/>'],
    ['no root', ' '],
    ['a document type', '<!DOCTYPE a><worksheet/>'],
  ])('is refused with %s', async (_, data) => {
    expect(await outcomeOf(withPart(SHEET, data))).toBe('UNREADABLE_XLSX');
  });
});

describe('the archive of an xlsx', () => {
  /** Many entries of the directory on one part, which is empty and long to decompress. */
  function manyEntries(blocks: number, count: number): Uint8Array {
    const content = Buffer.concat([
      Buffer.alloc(blocks * 5, Buffer.from([0, 0, 0, 0xff, 0xff])),
      Buffer.from([1, 0, 0, 0xff, 0xff]),
    ]);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    const entries = Array.from({ length: count }, (_, i) => {
      const name = Buffer.from(`${i}.xml`);
      const entry = Buffer.alloc(46);
      entry.writeUInt32LE(0x02014b50, 0);
      entry.writeUInt16LE(8, 10);
      entry.writeUInt32LE(content.length, 20);
      entry.writeUInt16LE(name.length, 28);
      return Buffer.concat([entry, name]);
    });
    const directory = Buffer.concat(entries);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(count, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(local.length + content.length, 16);
    return new Uint8Array(Buffer.concat([local, content, directory, end]));
  }

  it('is refused when its parts share their bytes', async () => {
    expect(await outcomeOf(manyEntries(400_000, 1600))).toBe('UNREADABLE_XLSX');
  });

  /** Two archives in one file: the usual directory is of the first, that of ZIP64 of the second. */
  function twoDirectories(first: ZipPart[], second: ZipPart[]): Uint8Array {
    const [a, b] = [first, second].map((parts) => Buffer.from(zip(parts)));
    const shift = a.length - 22;
    const bodyB = Buffer.from(b.subarray(0, -22));
    const endB = b.subarray(-22);
    const directory = endB.readUInt32LE(16);
    for (let at = directory; at < bodyB.length;) {
      bodyB.writeUInt32LE(bodyB.readUInt32LE(at + 42) + shift, at + 42);
      at += 46 + bodyB.readUInt16LE(at + 28) + bodyB.readUInt16LE(at + 30);
    }
    const record = Buffer.alloc(56);
    record.writeUInt32LE(0x06064b50, 0);
    record.writeBigUInt64LE(44n, 4);
    record.writeBigUInt64LE(BigInt(second.length), 24);
    record.writeBigUInt64LE(BigInt(second.length), 32);
    record.writeBigUInt64LE(BigInt(endB.readUInt32LE(12)), 40);
    record.writeBigUInt64LE(BigInt(directory + shift), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeBigUInt64LE(BigInt(shift + bodyB.length), 8);
    locator.writeUInt32LE(1, 16);
    const end = Buffer.from(a.subarray(-22));
    end.writeUInt32LE(0xffffffff, 12);
    return new Uint8Array(
      Buffer.concat([a.subarray(0, -22), bodyB, record, locator, end]),
    );
  }

  it('gives hucre the parts that were checked, when another directory has others', async () => {
    const parts = (text: string) => partsOf({ sheets: [{ rows: [[text]] }] });
    const bytes = twoDirectories(parts('checked'), parts('hidden'));
    const { rows } = await readBankFile(bytes, null);
    expect(rows[0].cells).toEqual([{ type: 'TEXT', text: 'checked' }]);
  });

  it('gives hucre no part that was not checked, whatever its name', async () => {
    const parts = partsOf({ sheets: [{ rows: ROWS }] }).map((part) => {
      if (part.name === SHEET) return { ...part, name: 'xl/s/' };
      return part.name === 'xl/_rels/workbook.xml.rels'
        ? {
            ...part,
            data: String(part.data).replace('worksheets/sheet1.xml', '/xl/s/'),
          }
        : part;
    });
    expect(await outcomeOf(zip(parts))).toBe('UNREADABLE_XLSX');
  });
});

describe('a file that is not hostile', () => {
  it.each<[string, ZipPart]>([
    ['a folder', { name: 'xl/', data: '', method: 0 }],
    ['an empty part', { name: 'xl/media/image1.png', data: '', method: 0 }],
    [
      'the data of a query, which Excel writes in UTF-16',
      {
        name: 'customXml/item1.xml',
        data: Buffer.from('\ufeff<DataMashup>AAAA</DataMashup>', 'utf16le'),
      },
    ],
  ])('is read with %s in the archive', async (_, part) => {
    const parts = partsOf({ sheets: [{ rows: ROWS }] });
    expect(await outcomeOf(zip([...parts, part]))).toBe(1);
  });

  it('is read with a comment after the sheet, one that has a tag, and a BOM', async () => {
    const sheet = `\ufeff<worksheet><!-- <row> --><sheetData>${rowsXml(ROWS)}</sheetData></worksheet><!-- by a program -->`;
    expect(await outcomeOf(withPart(SHEET, sheet))).toBe(1);
  });

  it('is read with a tag of many areas, as a format on scattered cells has', async () => {
    const areas = Array.from({ length: 20_000 }, (_, i) => `B${i}:C${i}`);
    const after = `<conditionalFormatting sqref="${areas.join(' ')}"/>`;
    const bytes = xlsx({ sheets: [{ rows: ROWS, after }] });
    expect(await outcomeOf(bytes)).toBe(1);
  });

  it('is read with the values that another workbook had, which are no other sheet', async () => {
    const link =
      '<externalLink><externalBook><sheetDataSet><sheetData sheetId="0"><row r="1"><cell r="A1"><v>5</v></cell></row></sheetData></sheetDataSet></externalBook></externalLink>';
    const parts = partsOf({ sheets: [{ rows: ROWS }] });
    const { hasMoreSheets } = await readBankFile(
      zip([
        ...parts,
        { name: 'xl/externalLinks/externalLink1.xml', data: link },
      ]),
      null,
    );
    expect(hasMoreSheets).toBe(false);
  });

  it('is read with a ">" inside an attribute, and with entities', async () => {
    const sheet = `<worksheet><sheetPr codeName='a > b'/><sheetData>${rowsXml([['a > b & c', cell(1, 'date')]])}</sheetData></worksheet>`;
    const { rows } = await readBankFile(withPart(SHEET, sheet), null);
    expect(rows[0].cells[0]).toEqual({ type: 'TEXT', text: 'a > b & c' });
  });
});
