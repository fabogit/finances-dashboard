import { crc32, inflateRawSync } from 'node:zlib';
import { fileTooLargeInside, unreadableXlsx } from './bank-file.errors.js';
import { MAX_DECOMPRESSED_BYTES } from './bank-file.limits.js';

/*
 * The zip that an xlsx is, read and written by us. hucre 1.4.0 bounds each
 * part and not their sum, does not verify that a part is the one that was
 * written, and can take another directory of the file than the usual one. So
 * it never sees the file of the user: it reads an archive that we write again
 * with the parts that were checked, and nothing else (checked-xlsx.ts).
 *
 * [TECHNICAL DEBT] Code of ours on a format that is not. It goes when hucre
 * verifies the CRC-32 while streaming and bounds the whole file.
 * Format: https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT
 */

/** A part of an xlsx, decompressed. */
export interface XlsxPart {
  name: string;
  content: Buffer;
}

/** The parts of a workbook; the others are pictures and settings of a printer. */
const XML_PART = /\.(?:xml|rels)$/i;

/**
 * XML that is no part of the sheets: the data of other programs, in any
 * encoding (Excel keeps its queries there, in UTF-16), and the values that
 * another workbook had. hucre does not open them.
 */
const OTHER_DATA = /^customXml\/|\/externalLinks\//i;

const END_OF_DIRECTORY = 0x06054b50;
const END_OF_DIRECTORY_START = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
const END_OF_DIRECTORY_BYTES = 22;
const DIRECTORY_ENTRY = 0x02014b50;
const DIRECTORY_ENTRY_BYTES = 46;
const LOCAL_HEADER = 0x04034b50;
const LOCAL_HEADER_BYTES = 30;

/** A number of 32 bits that is written elsewhere, in a field of ZIP64. */
const IN_ZIP64 = 0xffffffff;
const ZIP64_FIELD = 1;

/** The bit of the flags that says a part is encrypted. */
const ENCRYPTED = 1;

const CompressionMethod = { STORED: 0, DEFLATED: 8 } as const;

interface ZipEntry {
  name: string;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  offset: number;
}

/**
 * The XML parts of an xlsx. Refuses one that is damaged, that is not what it
 * declares, or that is over MAX_DECOMPRESSED_BYTES once decompressed: the
 * declared sizes of all the parts are summed first, then none is let past its
 * own.
 */
export function xmlPartsOf(bytes: Uint8Array): XlsxPart[] {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return entriesOf(file)
    .filter(({ name }) => XML_PART.test(name) && !OTHER_DATA.test(name))
    .map((entry) => ({ name: entry.name, content: contentOf(file, entry) }));
}

/** An archive with these parts and no other, not compressed. */
export function archiveOf(parts: readonly XlsxPart[]): Uint8Array {
  const files: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const { name, content } of parts) {
    const nameBytes = Buffer.from(name);
    const crc = crc32(content);
    const local = Buffer.alloc(LOCAL_HEADER_BYTES);
    local.writeUInt32LE(LOCAL_HEADER, 0);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(content.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    files.push(local, nameBytes, content);
    const entry = Buffer.alloc(DIRECTORY_ENTRY_BYTES);
    entry.writeUInt32LE(DIRECTORY_ENTRY, 0);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(content.length, 20);
    entry.writeUInt32LE(content.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    directory.push(entry, nameBytes);
    offset += local.length + nameBytes.length + content.length;
  }
  const entries = Buffer.concat(directory);
  const end = Buffer.alloc(END_OF_DIRECTORY_BYTES);
  end.writeUInt32LE(END_OF_DIRECTORY, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(entries.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, entries, end]);
}

/** The directory of the archive, once its declared sizes are within the limit. */
function entriesOf(file: Buffer): ZipEntry[] {
  const end = file.lastIndexOf(END_OF_DIRECTORY_START);
  if (end === -1 || end + END_OF_DIRECTORY_BYTES > file.length) {
    throw unreadableXlsx();
  }
  const count = file.readUInt16LE(end + 10);
  // An archive of ZIP64, for more than 65,534 parts or 4 GiB, has a mark here
  // that is no offset of this file: it is refused at the first entry.
  let position = file.readUInt32LE(end + 16);
  const entries = new Map<string, ZipEntry>();
  let size = 0;
  let compressedSize = 0;
  for (let i = 0; i < count; i += 1) {
    const { entry, next } = entryAt(file, position);
    if (entries.has(entry.name)) throw unreadableXlsx();
    entries.set(entry.name, entry);
    size += entry.size;
    if (size > MAX_DECOMPRESSED_BYTES) throw fileTooLargeInside();
    // Parts that share their bytes would be decompressed once for each.
    compressedSize += entry.compressedSize;
    if (compressedSize > file.length) throw unreadableXlsx();
    position = next;
  }
  return [...entries.values()];
}

function entryAt(
  file: Buffer,
  position: number,
): { entry: ZipEntry; next: number } {
  if (
    position + DIRECTORY_ENTRY_BYTES > file.length ||
    file.readUInt32LE(position) !== DIRECTORY_ENTRY
  ) {
    throw unreadableXlsx();
  }
  const extraStart =
    position + DIRECTORY_ENTRY_BYTES + file.readUInt16LE(position + 28);
  const extraEnd = extraStart + file.readUInt16LE(position + 30);
  const next = extraEnd + file.readUInt16LE(position + 32);
  if (next > file.length) throw unreadableXlsx();
  const name = file.subarray(position + DIRECTORY_ENTRY_BYTES, extraStart);
  const zip64 = zip64Numbers(file.subarray(extraStart, extraEnd));
  // In this order: ZIP64 has only the numbers that carry the mark.
  const numberAt = (at: number): number => {
    const value = file.readUInt32LE(position + at);
    if (value !== IN_ZIP64) return value;
    const long = zip64.shift();
    if (long === undefined) throw unreadableXlsx();
    return long;
  };
  const size = numberAt(24);
  const compressedSize = numberAt(20);
  const offset = numberAt(42);
  const method = file.readUInt16LE(position + 10);
  if (
    (file.readUInt16LE(position + 8) & ENCRYPTED) !== 0 ||
    (method !== CompressionMethod.STORED &&
      method !== CompressionMethod.DEFLATED)
  ) {
    throw unreadableXlsx();
  }
  const entry = {
    name: new TextDecoder().decode(name),
    method,
    crc: file.readUInt32LE(position + 16),
    compressedSize,
    size,
    offset,
  };
  return { entry, next };
}

/** The numbers of 64 bits among the extra fields of an entry. */
function zip64Numbers(extra: Buffer): number[] {
  let position = 0;
  while (position + 4 <= extra.length) {
    const start = position + 4;
    const end = start + extra.readUInt16LE(position + 2);
    if (extra.readUInt16LE(position) === ZIP64_FIELD) {
      const numbers: number[] = [];
      for (let at = start; at + 8 <= Math.min(end, extra.length); at += 8) {
        numbers.push(Number(extra.readBigUInt64LE(at)));
      }
      return numbers;
    }
    position = end;
  }
  return [];
}

/** A part, decompressed at most to its declared size and compared with its CRC-32. */
function contentOf(file: Buffer, entry: ZipEntry): Buffer {
  const { offset } = entry;
  if (
    offset + LOCAL_HEADER_BYTES > file.length ||
    file.readUInt32LE(offset) !== LOCAL_HEADER
  ) {
    throw unreadableXlsx();
  }
  const start =
    offset +
    LOCAL_HEADER_BYTES +
    file.readUInt16LE(offset + 26) +
    file.readUInt16LE(offset + 28);
  const content = inflate(
    file.subarray(start, start + entry.compressedSize),
    entry,
  );
  if (content.length !== entry.size || crc32(content) !== entry.crc) {
    throw unreadableXlsx();
  }
  return content;
}

function inflate(content: Buffer, { method, size }: ZipEntry): Buffer {
  if (method === CompressionMethod.STORED) return content;
  try {
    // zlib takes no limit of 0.
    return inflateRawSync(content, { maxOutputLength: Math.max(size, 1) });
  } catch {
    throw unreadableXlsx();
  }
}
