import { Logger } from '@nestjs/common';
import request from 'supertest';
import type { MockInstance } from 'vitest';
import { MISSING_ID } from './support/ids.js';
import {
  createTemplateOf,
  TemplateBody,
  templateInput,
  TEMPLATES,
} from './support/import-templates.js';
import {
  createLedgerApp,
  LedgerApp,
  resetWithFixedUser,
} from './support/ledger.js';
import {
  ACCOUNTS,
  createCategory,
  ErrorBody,
  openAccount,
} from './support/transactions.js';

// The templates that say how the files of a bank are written, whole with
// their category mappings, and the default one of an account (import.md §
// Import templates).
describe('Import templates (E2E)', () => {
  let ledger: LedgerApp;
  let warn: MockInstance<Logger['warn']>;

  const list = async () =>
    (await request(ledger.server).get(TEMPLATES).expect(200))
      .body as TemplateBody[];
  const post = (body: object) =>
    request(ledger.server).post(TEMPLATES).send(body);
  const patch = (id: string, body: object) =>
    request(ledger.server).patch(`${TEMPLATES}/${id}`).send(body);

  beforeAll(async () => {
    ledger = await createLedgerApp(new Date('2026-11-10T12:00:00.000Z'));
  });

  beforeEach(async () => {
    await resetWithFixedUser(ledger.db);
    warn = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await ledger.app.close();
    await ledger.db.$disconnect();
  });

  describe('POST and GET /import-templates', () => {
    it('creates a template with what it needs, and gives the rest a value', async () => {
      const created = await createTemplateOf(ledger);
      expect(created).toEqual({
        ...templateInput(),
        id: expect.any(String) as string,
        header: [],
        startRow: null,
        delimiter: null,
        bookedValue: null,
        matchWindowDays: 7,
        payeePrefixes: [],
        genericTexts: [],
        categoryMappings: [],
        createdAt: expect.any(String) as string,
        updatedAt: expect.any(String) as string,
      });
      expect(await list()).toEqual([created]);
    });

    it('saves and reads back a template with its header, a fee, a currency, a filter and the time in the column of the date', async () => {
      const { categoryId } = await createCategory(ledger, 'Food', 'Groceries');
      const input = templateInput({
        columns: {
          hasHeader: true,
          fields: {
            date: 'Date',
            time: 'Date',
            description: 'Text',
            amount: 'Amount',
            fee: 'Fee',
            currency: 'Currency',
            bankCategory: 'Category',
            bookingStatus: 'Status',
          },
          filter: { column: 'Product', value: 'Current' },
        },
        header: [
          'Product',
          'Date',
          'Text',
          'Amount',
          'Fee',
          'Currency',
          'Category',
          'Status',
        ],
        delimiter: ';',
        dateFormat: 'YYYY-MM-DD HH:mm:ss',
        bookedValue: 'Booked',
        matchWindowDays: 3,
        payeePrefixes: ['PAGAMENTO POS', 'STORNO'],
        genericTexts: ['STIPENDIO O PENSIONE'],
        categoryMappings: [
          { bankCategory: 'Bar', categoryId },
          { bankCategory: 'Spesa supermercato', categoryId },
        ],
      });
      const res = await post(input).expect(201);
      expect(res.body).toMatchObject(input);
      expect(await list()).toEqual([res.body]);
    });

    it('saves and reads back a template for a file without a header row', async () => {
      const input = templateInput({
        columns: {
          hasHeader: false,
          fields: { date: 1, description: 2, in: 3, out: 4 },
          filter: { column: 5, value: 'Current' },
        },
        startRow: 2,
        signConvention: 'IN_OUT',
      });
      const res = await post(input).expect(201);
      expect(res.body).toMatchObject({ ...input, header: [] });
    });

    it('saves the texts without the spaces around them, and the header without its last empty cells', async () => {
      const created = await createTemplateOf(ledger, {
        name: '  Everyday bank ',
        columns: {
          hasHeader: true,
          fields: { date: ' Date', description: 'Text ', amount: 'Amount' },
        },
        header: ['Date ', 'Text', ' Amount', '', ' '],
        payeePrefixes: [' STORNO '],
      });
      expect(created).toMatchObject({
        name: 'Everyday bank',
        columns: {
          fields: { date: 'Date', description: 'Text', amount: 'Amount' },
        },
        header: ['Date', 'Text', 'Amount'],
        payeePrefixes: ['STORNO'],
      });
    });

    it('lists the templates by name, ignoring case, and their mappings by the category of the bank', async () => {
      const { categoryId } = await createCategory(ledger, 'Food', 'Groceries');
      await createTemplateOf(ledger, {
        name: 'savings',
        categoryMappings: [
          { bankCategory: 'market', categoryId },
          { bankCategory: 'Bar', categoryId },
        ],
      });
      await createTemplateOf(ledger, { name: 'Card' });
      const templates = await list();
      expect(templates.map((t) => t.name)).toEqual(['Card', 'savings']);
      expect(templates[1].categoryMappings.map((m) => m.bankCategory)).toEqual([
        'Bar',
        'market',
      ]);
    });

    it('refuses a name already used, ignoring case and spaces (D-79)', async () => {
      await createTemplateOf(ledger);
      const res = await post(templateInput({ name: ' everyday BANK ' })).expect(
        409,
      );
      expect((res.body as ErrorBody).error).toBe('IMPORT_TEMPLATE_NAME_TAKEN');
      expect(await list()).toHaveLength(1);
    });

    it('refuses a template that cannot work, naming the field (IMP-25)', async () => {
      const fields = { date: 'Date', description: 'Description', in: 'In' };
      const res = await post(
        templateInput({
          signConvention: 'IN_OUT',
          columns: { hasHeader: true, fields },
        }),
      ).expect(400);
      expect((res.body as ErrorBody).message).toContain('columns.fields.out: ');
      expect(await list()).toEqual([]);
    });

    it('refuses a mapping on a category that does not exist, and saves nothing (D-143)', async () => {
      const { categoryId } = await createCategory(ledger, 'Food', 'Groceries');
      const res = await post(
        templateInput({
          categoryMappings: [
            { bankCategory: 'Bar', categoryId },
            { bankCategory: 'Fuel', categoryId: MISSING_ID },
          ],
        }),
      ).expect(422);
      expect(res.body).toMatchObject({
        error: 'UNKNOWN_CATEGORY',
        message: expect.stringContaining(
          'categoryMappings.1.categoryId',
        ) as string,
      });
      expect(await list()).toEqual([]);
    });

    it('writes no text of a refused template in the message, nor in the log', async () => {
      await createTemplateOf(ledger, { name: 'Secret' });
      const taken = await post(templateInput({ name: 'Secret' })).expect(409);
      const secretKey = { date: 'Date', description: 'Text', Secret: 'x' };
      const unknownField = await post(
        templateInput({ columns: { hasHeader: true, fields: secretKey } }),
      ).expect(400);
      expect((unknownField.body as ErrorBody).message).toContain(
        'columns.fields: ',
      );
      const refused = [taken, unknownField];
      for (const input of [
        { bookedValue: 'Secret' },
        { payeePrefixes: ['Secret', 'Secret'] },
        { columns: { hasHeader: true, fields: {}, Secret: 'x' } },
        {
          columns: {
            hasHeader: true,
            fields: {},
            filter: { column: 'Product', value: 'Current', Secret: 'x' },
          },
        },
      ]) {
        refused.push(await post(templateInput(input)).expect(400));
      }
      for (const res of refused) expect(res.text).not.toContain('Secret');
      expect(warn).toHaveBeenCalled();
      expect(JSON.stringify(warn.mock.calls)).not.toContain('Secret');
    });
  });

  describe('PATCH /import-templates/:id', () => {
    it('changes what is sent and leaves the rest', async () => {
      const { categoryId } = await createCategory(ledger, 'Food', 'Groceries');
      const created = await createTemplateOf(ledger, {
        payeePrefixes: ['STORNO'],
        categoryMappings: [{ bankCategory: 'Bar', categoryId }],
      });
      const res = await patch(created.id, {
        name: 'Other bank',
        matchWindowDays: 90,
        delimiter: ';',
      }).expect(200);
      expect(res.body).toEqual({
        ...created,
        name: 'Other bank',
        matchWindowDays: 90,
        delimiter: ';',
        updatedAt: expect.any(String) as string,
      });
      expect(await list()).toEqual([res.body]);
    });

    it('changes nothing with an empty body, not even updatedAt', async () => {
      const created = await createTemplateOf(ledger);
      const res = await patch(created.id, {}).expect(200);
      expect(res.body).toEqual(created);
    });

    it('replaces the columns whole, and clears with null what a template can do without', async () => {
      const created = await createTemplateOf(ledger, {
        columns: {
          hasHeader: true,
          fields: {
            date: 'Date',
            description: 'Text',
            amount: 'Amount',
            bookingStatus: 'Status',
          },
        },
        bookedValue: 'Booked',
        delimiter: ';',
      });
      const { columns } = templateInput();
      const res = await patch(created.id, {
        columns,
        bookedValue: null,
        delimiter: null,
      }).expect(200);
      expect(res.body).toMatchObject({ bookedValue: null, delimiter: null });
      expect((res.body as TemplateBody).columns).toEqual(columns);
    });

    it('saves, changes and empties the two lists of wordings', async () => {
      const { id } = await createTemplateOf(ledger);
      const set = await patch(id, {
        payeePrefixes: ['PAGAMENTO POS', 'STORNO'],
        genericTexts: ['STIPENDIO O PENSIONE'],
      }).expect(200);
      expect(set.body).toMatchObject({
        payeePrefixes: ['PAGAMENTO POS', 'STORNO'],
        genericTexts: ['STIPENDIO O PENSIONE'],
      });
      const changed = await patch(id, { payeePrefixes: ['STORNO'] });
      expect(changed.body).toMatchObject({
        payeePrefixes: ['STORNO'],
        genericTexts: ['STIPENDIO O PENSIONE'],
      });
      const emptied = await patch(id, { payeePrefixes: [], genericTexts: [] });
      expect(emptied.body).toMatchObject({
        payeePrefixes: [],
        genericTexts: [],
      });
    });

    it.each([
      ['51 wordings', Array.from({ length: 51 }, (_, i) => `P${i}`), ''],
      ['a wording of 101 characters', ['x'.repeat(101)], '.0'],
      ['an empty wording', ['STORNO', ' '], '.1'],
      ['a wording twice, ignoring case', ['STORNO', 'Storno'], '.1'],
    ])('refuses %s in either list, naming the field', async (_, texts, at) => {
      const { id } = await createTemplateOf(ledger);
      for (const field of ['payeePrefixes', 'genericTexts']) {
        const res = await patch(id, { [field]: texts }).expect(400);
        expect((res.body as ErrorBody).message).toContain(`${field}${at}: `);
      }
    });

    it('replaces the category mappings whole, and leaves them when they are not sent', async () => {
      const food = await createCategory(ledger, 'Food', 'Groceries');
      const bars = await createCategory(ledger, 'Food', 'Bars');
      const { id } = await createTemplateOf(ledger, {
        categoryMappings: [
          { bankCategory: 'Bar', categoryId: food.categoryId },
          { bankCategory: 'Market', categoryId: food.categoryId },
        ],
      });
      const mappings = [{ bankCategory: 'BAR', categoryId: bars.categoryId }];
      const res = await patch(id, { categoryMappings: mappings }).expect(200);
      expect((res.body as TemplateBody).categoryMappings).toEqual(mappings);
      const renamed = await patch(id, { name: 'Other' }).expect(200);
      expect((renamed.body as TemplateBody).categoryMappings).toEqual(mappings);
      const emptied = await patch(id, { categoryMappings: [] }).expect(200);
      expect((emptied.body as TemplateBody).categoryMappings).toEqual([]);
    });

    it('refuses a mapping on a category that does not exist, and changes nothing', async () => {
      const created = await createTemplateOf(ledger);
      const res = await patch(created.id, {
        name: 'Other',
        categoryMappings: [{ bankCategory: 'Bar', categoryId: MISSING_ID }],
      }).expect(422);
      expect((res.body as ErrorBody).error).toBe('UNKNOWN_CATEGORY');
      expect(await list()).toEqual([created]);
    });

    it.each<[string, object, string]>([
      [
        'the sign convention alone, without its columns',
        { signConvention: 'IN_OUT' },
        'columns.fields.in',
      ],
      [
        'columns without a header row, without their start row',
        {
          columns: {
            hasHeader: false,
            fields: { date: 1, description: 2, amount: 3 },
          },
          header: [],
        },
        'startRow',
      ],
      [
        'a column that the saved header does not have',
        {
          columns: {
            hasHeader: true,
            fields: { date: 'Date', description: 'Text', amount: 'Total' },
          },
        },
        'columns.fields.amount',
      ],
      [
        'a booked value without its column',
        { bookedValue: 'X' },
        'bookedValue',
      ],
    ])(
      'refuses %s, which the saved template does not agree with (IMP-25)',
      async (_, change, field) => {
        const created = await createTemplateOf(ledger, {
          header: ['Date', 'Text', 'Amount'],
        });
        const res = await patch(created.id, change).expect(422);
        expect((res.body as ErrorBody).error).toBe(
          'IMPORT_TEMPLATE_INCONSISTENT',
        );
        expect((res.body as ErrorBody).message).toContain(`${field}: `);
        expect(await list()).toEqual([created]);
      },
    );

    it('takes the sign convention with its columns', async () => {
      const { id } = await createTemplateOf(ledger);
      const change = {
        signConvention: 'IN_OUT',
        columns: {
          hasHeader: true,
          fields: { date: 'Date', description: 'Text', in: 'In', out: 'Out' },
        },
      };
      const res = await patch(id, change).expect(200);
      expect(res.body).toMatchObject(change);
    });

    it('refuses the name of another template, and takes its own in another case', async () => {
      await createTemplateOf(ledger, { name: 'Card' });
      const { id } = await createTemplateOf(ledger);
      const res = await patch(id, { name: 'CARD' }).expect(409);
      expect((res.body as ErrorBody).error).toBe('IMPORT_TEMPLATE_NAME_TAKEN');
      await patch(id, { name: 'EVERYDAY BANK' }).expect(200);
    });

    it('answers 404 for a template that does not exist, with a body or without', async () => {
      for (const body of [{ name: 'X' }, {}]) {
        const res = await patch(MISSING_ID, body).expect(404);
        expect((res.body as ErrorBody).error).toBe('IMPORT_TEMPLATE_NOT_FOUND');
      }
    });
  });

  describe('the default template of an account', () => {
    const setDefault = (accountId: string, id: string | null) =>
      request(ledger.server)
        .patch(`${ACCOUNTS}/${accountId}`)
        .send({ defaultImportTemplateId: id });
    const account = async (id: string) =>
      (await request(ledger.server).get(`${ACCOUNTS}/${id}`).expect(200))
        .body as { defaultImportTemplateId: string | null; updatedAt: string };

    it('is chosen, changed and cleared, and stays when it is not sent', async () => {
      const accountId = await openAccount(ledger, { name: 'Checking' });
      const first = await createTemplateOf(ledger);
      const second = await createTemplateOf(ledger, { name: 'Card' });
      for (const id of [first.id, second.id]) {
        const res = await setDefault(accountId, id).expect(200);
        expect(res.body).toMatchObject({ defaultImportTemplateId: id });
      }
      await request(ledger.server)
        .patch(`${ACCOUNTS}/${accountId}`)
        .send({ name: 'Main' })
        .expect(200);
      expect((await account(accountId)).defaultImportTemplateId).toBe(
        second.id,
      );
      const cleared = await setDefault(accountId, null).expect(200);
      expect(cleared.body).toMatchObject({ defaultImportTemplateId: null });
    });

    it('can be chosen on a closed account: it moves no balance (D-115)', async () => {
      const accountId = await openAccount(ledger, { name: 'Old' });
      await request(ledger.server)
        .post(`${ACCOUNTS}/${accountId}/close`)
        .send({})
        .expect(200);
      const { id } = await createTemplateOf(ledger);
      const res = await setDefault(accountId, id).expect(200);
      expect(res.body).toMatchObject({ defaultImportTemplateId: id });
    });

    it('is refused when it does not exist, with nothing changed (D-143)', async () => {
      const accountId = await openAccount(ledger, { name: 'Checking' });
      const before = await account(accountId);
      const res = await request(ledger.server)
        .patch(`${ACCOUNTS}/${accountId}`)
        .send({ name: 'Main', defaultImportTemplateId: MISSING_ID })
        .expect(422);
      expect(res.body).toMatchObject({
        error: 'UNKNOWN_DEFAULT_IMPORT_TEMPLATE',
        message: expect.stringContaining('defaultImportTemplateId') as string,
      });
      expect(await account(accountId)).toEqual(before);
    });

    it('is cleared by the deletion of the template, on every account that uses it and on no other (IMP-26)', async () => {
      const { categoryId } = await createCategory(ledger, 'Food', 'Groceries');
      const deleted = await createTemplateOf(ledger, {
        categoryMappings: [{ bankCategory: 'Bar', categoryId }],
      });
      const kept = await createTemplateOf(ledger, { name: 'Card' });
      const ids: string[] = [];
      for (const [name, template] of [
        ['Checking', deleted.id],
        ['Savings', deleted.id],
        ['Card', kept.id],
      ]) {
        const id = await openAccount(ledger, { name });
        await setDefault(id, template).expect(200);
        ids.push(id);
      }
      const before = await Promise.all(ids.map(account));

      await request(ledger.server)
        .delete(`${TEMPLATES}/${deleted.id}`)
        .expect(204)
        .expect('');

      const after = await Promise.all(ids.map(account));
      for (const i of [0, 1]) {
        expect(after[i]).toEqual({
          ...before[i],
          defaultImportTemplateId: null,
          updatedAt: after[i].updatedAt,
        });
      }
      expect(after[2]).toEqual(before[2]);
      expect(await list()).toEqual([kept]);
      expect(await ledger.db.importTemplateCategoryMapping.count()).toBe(0);
      expect(
        await ledger.db.category.count({ where: { id: categoryId } }),
      ).toBe(1);
    });
  });

  describe('DELETE /import-templates/:id', () => {
    it('answers 404 for a template that does not exist', async () => {
      const res = await request(ledger.server)
        .delete(`${TEMPLATES}/${MISSING_ID}`)
        .expect(404);
      expect((res.body as ErrorBody).error).toBe('IMPORT_TEMPLATE_NOT_FOUND');
    });
  });
});
