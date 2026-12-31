import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { BankSheet } from '../../src/modules/imports/file/bank-sheet.js';
import type {
  ImportCandidate,
  ImportRow,
} from '../../src/modules/imports/file/import-row.js';
import { readBankFile } from '../../src/modules/imports/file/read-bank-file.js';

const EXAMPLES = resolve(import.meta.dirname, '../fixtures/bank-files');

/** The bytes of an example bank file; every one has only invented data. */
export const exampleBytes = (name: string): Uint8Array =>
  readFileSync(resolve(EXAMPLES, name));

/** The sheet of an example bank file. */
export const readExample = (
  name: string,
  delimiter: string | null,
): Promise<BankSheet> => readBankFile(exampleBytes(name), delimiter);

/** The candidate of a row; fails on a row with an error, showing it. */
export function candidateOf(row: ImportRow): ImportCandidate {
  if (row.type === 'CANDIDATE') return row.candidate;
  throw new Error(`Not a candidate: ${JSON.stringify(row)}`);
}
