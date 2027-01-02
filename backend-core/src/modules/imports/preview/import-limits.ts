import type { ImportCandidate } from '../file/import-row.js';

const MIB = 2 ** 20;

/**
 * The rows of an import for each MiB of `UPLOAD_MAX_BYTES`: 1,500 with the
 * default of 5 MiB, twice a year of an ordinary account. The confirmation
 * sends every row back within the same number of bytes (#193), and a row with
 * everything that it can carry takes about 3.3 kB there (D-172).
 */
const ROWS_PER_MIB = 300;

/**
 * The most rows of an import, whatever the size of a file: those that the
 * reader takes (MAX_FILE_ROWS). #193 confirms it, or lowers it, once it has
 * measured the writing of as many rows in one database transaction.
 */
const ROWS_CEILING = 10_000;

/** The part of `UPLOAD_MAX_BYTES` for the original values, in tenths. */
const ORIGINALS_TENTHS = 3;

/** What one import can hold. */
export interface ImportLimits {
  /** The rows to import, good or with an error; not the empty ones, nor those left out by the filter. */
  maxRows: number;
  /** The original values of all the rows together, as originalBytes measures them. */
  maxOriginalBytes: number;
}

/**
 * The limits of an import, from `UPLOAD_MAX_BYTES`, so that a file that passes
 * here fits in its confirmation. Both stop growing at ROWS_CEILING.
 */
export function importLimits(uploadMaxBytes: number): ImportLimits {
  const bytes = Math.min(uploadMaxBytes, (ROWS_CEILING / ROWS_PER_MIB) * MIB);
  return {
    maxRows: Math.min(
      Math.floor((uploadMaxBytes * ROWS_PER_MIB) / MIB),
      ROWS_CEILING,
    ),
    maxOriginalBytes: Math.floor((bytes * ORIGINALS_TENTHS) / 10),
  };
}

/** The bytes that the original values of a row take in a JSON body. */
export const originalBytes = (original: Partial<ImportCandidate>): number =>
  Buffer.byteLength(JSON.stringify(original));

/**
 * Bytes as MiB with one decimal, rounded down: `1.5 MiB`. One byte is added
 * because importLimits has already dropped a part of one: 30% of 1 MiB would
 * otherwise be written 0.2.
 */
export const formatMib = (bytes: number): string =>
  `${Math.floor(((bytes + 1) * 10) / MIB) / 10} MiB`;

/** Stands for the most rows in the OpenAPI texts, as UPLOAD_LIMIT_PLACEHOLDER does for the file. */
export const IMPORT_MAX_ROWS_PLACEHOLDER = '{IMPORT_MAX_ROWS}';

/** Stands for the most original values, in MiB, in the OpenAPI texts. */
export const IMPORT_MAX_TEXT_PLACEHOLDER = '{IMPORT_MAX_TEXT}';

/** A text of the OpenAPI document with the limits in force in place of the placeholders. */
export function writeImportLimits(
  text: string,
  uploadMaxBytes: number,
): string {
  const { maxRows, maxOriginalBytes } = importLimits(uploadMaxBytes);
  return text
    .replaceAll(IMPORT_MAX_ROWS_PLACEHOLDER, String(maxRows))
    .replaceAll(IMPORT_MAX_TEXT_PLACEHOLDER, formatMib(maxOriginalBytes));
}
