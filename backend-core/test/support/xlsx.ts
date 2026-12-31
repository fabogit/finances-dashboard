import { crc32, deflateRawSync } from 'node:zlib';

/*
 * Writes the xlsx files of the tests of the bank file reader, valid or not.
 * Ours and not hucre's writer: a file written by the library that reads it
 * proves little, and none would write one that lies about its size.
 */

/** A part of a zip; what is not given is true. */
export interface ZipPart {
  name: string;
  data: string | Uint8Array;
  /** The size the directory declares once decompressed. */
  declaredSize?: number;
  /** The compressed size the directory declares. */
  declaredCompressedSize?: number;
  crc?: number;
  /** 8 is deflate, 0 no compression. The data are compressed as 8 unless it is 0. */
  method?: number;
  isEncrypted?: boolean;
  /** Whether the directory has the sizes in its ZIP64 fields, as some programs write. */
  isZip64?: boolean;
}

const ZIP64_MARK = 0xffffffff;

/** A zip archive of these parts, in this order. */
export function zip(parts: readonly ZipPart[]): Uint8Array {
  const files: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const part of parts) {
    const data = Buffer.from(part.data);
    const name = Buffer.from(part.name);
    const method = part.method ?? 8;
    const content = method === 0 ? data : deflateRawSync(data, { level: 9 });
    const flags = part.isEncrypted ? 1 : 0;
    const crc = part.crc ?? crc32(data);
    const size = part.declaredSize ?? data.length;
    const compressed = part.declaredCompressedSize ?? content.length;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(content.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    files.push(local, name, content);

    const zip64 = Buffer.alloc(part.isZip64 ? 28 : 0);
    if (part.isZip64) {
      zip64.writeUInt16LE(1, 0);
      zip64.writeUInt16LE(24, 2);
      zip64.writeBigUInt64LE(BigInt(size), 4);
      zip64.writeBigUInt64LE(BigInt(compressed), 12);
      zip64.writeBigUInt64LE(BigInt(offset), 20);
    }
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(flags, 8);
    entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(part.isZip64 ? ZIP64_MARK : compressed, 20);
    entry.writeUInt32LE(part.isZip64 ? ZIP64_MARK : size, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt16LE(zip64.length, 30);
    entry.writeUInt32LE(part.isZip64 ? ZIP64_MARK : offset, 42);
    directory.push(entry, name, zip64);
    offset += local.length + name.length + content.length;
  }
  const entries = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(entries.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...files, entries, end]));
}

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const RELATIONS =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** The styles of the cells: the number of each is its place in CELL_STYLES. */
const CELL_STYLES = {
  general: 0,
  date: 1,
  dateTime: 2,
  time: 3,
  /** `[$ EUR]`, as a bank can write its amounts. */
  eurosWithSpace: 4,
  /** `[$ USD]`, which hucre 1.4.0 takes for a date (#716). */
  dollarsWithSpace: 5,
} as const;

const STYLES =
  '<numFmts count="3">' +
  '<numFmt numFmtId="170" formatCode="yyyy\\-mm\\-dd\\ hh:mm:ss"/>' +
  '<numFmt numFmtId="171" formatCode="[$ EUR]\\ #,##0.00"/>' +
  '<numFmt numFmtId="172" formatCode="[$ USD]\\ #,##0.00"/></numFmts>' +
  '<cellXfs>' +
  [0, 14, 170, 21, 171, 172].map((id) => `<xf numFmtId="${id}"/>`).join('') +
  '</cellXfs>';

const escapeXml = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;');

/** The XML of a cell: a text, a number, nothing, or what `cell` writes. */
export type TestCell = string | number | null | { xml: string };

/** A number with a style: dates and times are numbers in an xlsx. */
export const cell = (
  value: number,
  style: keyof typeof CELL_STYLES,
): TestCell => ({ xml: `s="${CELL_STYLES[style]}"><v>${value}</v>` });

/** A text of the shared part, by its position in `sharedStrings`. */
export const sharedCell = (index: number): TestCell => ({
  xml: `t="s"><v>${index}</v>`,
});

const columnOf = (index: number): string =>
  index < 26
    ? String.fromCharCode(65 + index)
    : columnOf(Math.floor(index / 26) - 1) + columnOf(index % 26);

/** The rows of a sheet as XML; `null` for a row that the file does not write. */
export function rowsXml(rows: readonly (readonly TestCell[] | null)[]): string {
  return rows
    .map((cells, r) => {
      if (cells === null) return '';
      const xml = cells.map((value, c) => {
        if (value === null) return '';
        const open = `<c r="${columnOf(c)}${r + 1}" `;
        if (typeof value === 'object') return `${open}${value.xml}</c>`;
        return typeof value === 'number'
          ? `${open}><v>${value}</v></c>`
          : `${open}t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
      });
      return `<row r="${r + 1}">${xml.join('')}</row>`;
    })
    .join('');
}

export interface TestSheet {
  /** The rows, or their XML. */
  rows: readonly (readonly TestCell[] | null)[] | string;
  isHidden?: boolean;
  /** What stands before the rows, such as `<dimension ref="A1:B2"/>`. */
  before?: string;
  /** What stands after the rows, such as the merged cells. */
  after?: string;
  /** What follows the closing tag; to cut the sheet short, see `partsOf`. */
  part?: Partial<ZipPart>;
}

export interface TestWorkbook {
  sheets: readonly TestSheet[];
  sharedStrings?: readonly string[];
  /** The name of the part of the shared strings, when it is not the usual one. */
  sharedStringsPart?: string;
  /** Whether the dates count from 1904, as in the old files of a Mac. */
  is1904?: boolean;
  extraParts?: readonly ZipPart[];
}

/** The parts of an xlsx, to be changed before `zip` for a broken file. */
export function partsOf(workbook: TestWorkbook): ZipPart[] {
  const { sheets, sharedStrings, sharedStringsPart, is1904 } = workbook;
  const relation = (id: string, type: string, target: string) =>
    `<Relationship Id="${id}" Type="${RELATIONS}/${type}" Target="${target}"/>`;
  return [
    {
      name: '[Content_Types].xml',
      data: '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    },
    {
      name: '_rels/.rels',
      data: `<Relationships>${relation('r1', 'officeDocument', 'xl/workbook.xml')}</Relationships>`,
    },
    {
      name: 'xl/workbook.xml',
      data:
        `<workbook xmlns="${MAIN}" xmlns:r="${RELATIONS}">` +
        `<workbookPr${is1904 ? ' date1904="1"' : ''}/><sheets>` +
        sheets
          .map(
            ({ isHidden }, i) =>
              `<sheet name="Sheet${i + 1}" sheetId="${i + 1}"${isHidden ? ' state="hidden"' : ''} r:id="s${i + 1}"/>`,
          )
          .join('') +
        '</sheets></workbook>',
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data:
        '<Relationships>' +
        sheets
          .map((_, i) =>
            relation(`s${i + 1}`, 'worksheet', `worksheets/sheet${i + 1}.xml`),
          )
          .join('') +
        relation('st', 'styles', 'styles.xml') +
        (sharedStrings
          ? relation('ss', 'sharedStrings', 'sharedStrings.xml')
          : '') +
        '</Relationships>',
    },
    {
      name: 'xl/styles.xml',
      data: `<styleSheet xmlns="${MAIN}">${STYLES}</styleSheet>`,
    },
    ...(sharedStrings
      ? [
          {
            name: `xl/${sharedStringsPart ?? 'sharedStrings.xml'}`,
            data: `<sst xmlns="${MAIN}">${sharedStrings.map((text) => `<si><t>${escapeXml(text)}</t></si>`).join('')}</sst>`,
          },
        ]
      : []),
    ...sheets.map(({ rows, before = '', after = '', part }, i) => ({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data:
        `<?xml version="1.0" encoding="UTF-8"?>\n<worksheet xmlns="${MAIN}">${before}<sheetData>` +
        (typeof rows === 'string' ? rows : rowsXml(rows)) +
        `</sheetData>${after}</worksheet>`,
      ...part,
    })),
    ...(workbook.extraParts ?? []),
  ];
}

/** An xlsx file. */
export const xlsx = (workbook: TestWorkbook): Uint8Array =>
  zip(partsOf(workbook));
