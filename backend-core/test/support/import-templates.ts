import request from 'supertest';
import type { ImportColumns } from '../../src/modules/import-templates/import-columns.js';
import type { LedgerApp } from './ledger.js';

export const TEMPLATES = '/api/v1/import-templates';

/** An import template as the API answers it. */
export interface TemplateBody {
  id: string;
  name: string;
  columns: ImportColumns;
  header: string[];
  startRow: number | null;
  delimiter: string | null;
  dateFormat: string;
  decimalSeparator: string;
  signConvention: string;
  bookedValue: string | null;
  matchWindowDays: number;
  payeePrefixes: string[];
  genericTexts: string[];
  categoryMappings: { bankCategory: string; categoryId: string }[];
  createdAt: string;
  updatedAt: string;
}

/** The smallest template of an invented bank, with the changes. */
export const templateInput = (change: object = {}) => ({
  name: 'Everyday bank',
  columns: {
    hasHeader: true,
    fields: { date: 'Date', description: 'Text', amount: 'Amount' },
  },
  dateFormat: 'DD/MM/YYYY',
  decimalSeparator: ',',
  signConvention: 'SIGNED',
  ...change,
});

/** Creates a template through the API and answers it. */
export async function createTemplateOf(
  ledger: LedgerApp,
  change: object = {},
): Promise<TemplateBody> {
  const res = await request(ledger.server)
    .post(TEMPLATES)
    .send(templateInput(change))
    .expect(201);
  return res.body as TemplateBody;
}
