import request, { type Test } from 'supertest';
import type { ImportPreview } from '../../src/modules/imports/dto/import-preview-response.dto.js';
import { templateInput } from './import-templates.js';
import type { LedgerApp } from './ledger.js';

export const PREVIEW = '/api/v1/imports/preview';

/** A csv of these lines. */
export const csv = (...lines: string[]): Buffer =>
  Buffer.from(lines.join('\n'));

/** What the form of a preview has besides the file. */
export interface PreviewForm {
  accountId: string;
  importTemplateId?: string;
  /** Sent as JSON; a text is sent as it is. */
  mapping?: object | string;
}

/** Sends a file to the preview, as the form of a browser. */
export function sendFile(
  ledger: LedgerApp,
  file: Uint8Array,
  { mapping, ...fields }: PreviewForm,
  field = 'file',
): Test {
  const test = request(ledger.server).post(PREVIEW).field(fields);
  if (mapping !== undefined) {
    test.field(
      'mapping',
      typeof mapping === 'string' ? mapping : JSON.stringify(mapping),
    );
  }
  return test.attach(field, Buffer.from(file), 'movements.csv');
}

/** The preview of a file that is accepted. */
export async function previewOf(
  ledger: LedgerApp,
  file: Uint8Array,
  form: PreviewForm,
): Promise<ImportPreview> {
  const res = await sendFile(ledger, file, form);
  if (res.status !== 200) {
    throw new Error(`POST ${PREVIEW}: ${res.status} ${res.text}`);
  }
  return res.body as ImportPreview;
}

/** The mapping of a csv with the columns Date, Text and Amount, and the changes. */
export const mappingInput = (change: object = {}) => {
  const { name: _, ...mapping } = templateInput({ delimiter: ';', ...change });
  return mapping;
};

/** A csv of `count` rows with the columns of mappingInput, made by `textOf`. */
export const csvOfRows = (
  count: number,
  textOf: (i: number) => string = (i) => `SHOP ${i}`,
): Buffer =>
  csv(
    'Date;Text;Amount',
    ...Array.from({ length: count }, (_, i) => `03/10/2026;${textOf(i)};-1,20`),
  );
