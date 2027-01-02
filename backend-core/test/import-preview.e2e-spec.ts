import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import request from 'supertest';
import { apiErrorSchema } from '../src/common/api-error.schema.js';
import { ImportPreviewRepository } from '../src/modules/imports/import-preview.repository.js';
import { RULES_MAX_MS } from '../src/modules/imports/import-preview.service.js';
import { ScienceService } from '../src/modules/science/science.service.js';
import { createFullApp } from './create-app.js';
import { exampleBytes } from './support/bank-files.js';
import { MISSING_ID } from './support/ids.js';
import { createTemplateOf } from './support/import-templates.js';
import {
  csv,
  csvOfRows,
  mappingInput,
  PREVIEW,
  previewOf,
  sendFile,
} from './support/imports.js';
import {
  createLedgerApp,
  type LedgerApp,
  resetWithFixedUser,
} from './support/ledger.js';
import { captureLog } from './support/log.js';
import { PAYEES } from './support/payees.js';
import type { OwnedDelegate } from './support/rows.js';
import {
  createRule,
  onPayee,
  onText,
  setCategory,
  setNotes,
  setPayee,
} from './support/rules.js';
import {
  ACCOUNTS,
  createCategory,
  openAccount,
  TRANSACTIONS,
  writePayee,
} from './support/transactions.js';
import { xlsx } from './support/xlsx.js';

/** Stands for the name and the account number that a bank writes above the header. */
const SECRET = 'Zanzibar Quetzalcoatl';

// The preview of an import (documents/flows/import.md, rules-payees.md), on the
// real application: nothing is ever written.
describe('The preview of an import (E2E)', () => {
  let ledger: LedgerApp;
  let checking: string;

  beforeAll(async () => {
    ledger = await createLedgerApp(new Date('2026-11-10T12:00:00.000Z'));
  });

  beforeEach(async () => {
    await resetWithFixedUser(ledger.db);
    checking = await openAccount(ledger, { name: 'Checking' });
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await ledger.app.close();
    await ledger.db.$disconnect();
  });

  /** Every row of every table, by the models of the schema: a new one is here by itself. */
  const everything = async () => {
    const tables: Record<string, unknown[]> = {
      User: await ledger.db.user.findMany(),
    };
    for (const model of Object.values(Prisma.ModelName)) {
      if (model === 'User') continue;
      const delegate = (model[0].toLowerCase() +
        model.slice(1)) as OwnedDelegate;
      const table = ledger.db[delegate] as unknown as {
        findMany(args: object): Promise<unknown[]>;
      };
      tables[model] = await table.findMany({ orderBy: { id: 'asc' } });
    }
    return tables;
  };
  const setDefault = (accountId: string, defaultImportTemplateId: string) =>
    request(ledger.server)
      .patch(`${ACCOUNTS}/${accountId}`)
      .send({ defaultImportTemplateId })
      .expect(200);
  /** The rows of a csv with the columns Date, Text and Amount. */
  const rowsOf = async (mapping: object, ...lines: string[]) =>
    (
      await previewOf(ledger, csv('Date;Text;Amount', ...lines), {
        accountId: checking,
        mapping: mappingInput(mapping),
      })
    ).rows;
  /** One row for each text of the bank. */
  const rowsOfTexts = (mapping: object, ...texts: string[]) =>
    rowsOf(mapping, ...texts.map((text) => `03/10/2026;${text};-1,20`));

  describe('IMP-1: the preview writes nothing', () => {
    it('shows the 20 rows, and no table changes', async () => {
      const template = await createTemplateOf(ledger, {
        delimiter: ';',
        header: ['Date', 'Text', 'Amount'],
      });
      await writePayee(ledger, 'Shop 1');
      await createRule(
        ledger,
        [onText('DESCRIPTION', 'SHOP')],
        [setNotes('From a rule')],
      );
      for (let i = 0; i < 10; i++) {
        await request(ledger.server)
          .post(TRANSACTIONS)
          .send({ accountId: checking, date: '2026-10-01', amount: -100 })
          .expect(201);
      }
      const before = await everything();
      expect(Object.keys(before)).toHaveLength(
        Object.keys(Prisma.ModelName).length,
      );
      expect(before.Transaction).toHaveLength(11);

      const preview = await previewOf(ledger, csvOfRows(20), {
        accountId: checking,
        importTemplateId: template.id,
      });
      await previewOf(ledger, csvOfRows(20), {
        accountId: checking,
        mapping: mappingInput(),
      });

      expect(preview.rows).toHaveLength(20);
      expect(preview.totals).toMatchObject({ rows: 20, selected: 20 });
      expect(await everything()).toEqual(before);
    });
  });

  it('IMP-2: the payee and the category of a row, each with its source', async () => {
    const groceries = await createCategory(ledger, 'Food', 'Groceries');
    const supermarket = await createCategory(ledger, 'Food', 'Supermarket');
    const payee = await request(ledger.server)
      .post(PAYEES)
      .send({ name: 'Esselunga', defaultCategoryId: groceries.categoryId })
      .expect(201);
    const { id: esselunga } = payee.body as { id: string };
    const rule = await createRule(
      ledger,
      [onText('IMPORTED_PAYEE', 'ESSELUNGA')],
      [setPayee(esselunga)],
    );
    const template = await createTemplateOf(ledger, {
      columns: {
        hasHeader: true,
        fields: {
          date: 'Data',
          description: 'Descrizione',
          amount: 'Importo',
          bankCategory: 'Categoria',
          bookingStatus: 'Stato',
        },
      },
      delimiter: ';',
      bookedValue: 'Contabilizzato',
      payeePrefixes: ['PAGAMENTO POS'],
      header: ['Data', 'Descrizione', 'Importo', 'Categoria', 'Stato'],
      categoryMappings: [
        {
          bankCategory: 'Spesa supermercato',
          categoryId: supermarket.categoryId,
        },
      ],
    });

    const preview = await previewOf(
      ledger,
      csv(
        'Data;Descrizione;Importo;Categoria;Stato',
        '03/10/2026;PAGAMENTO POS ESSELUNGA MILANO 1234;-62,40;Spesa supermercato;Contabilizzato',
        '31/02/2026;BAR CENTRALE;-1,20;Ristoranti;Contabilizzato',
        '05/10/2026;PAGAMENTO POS LIBRERIA PONTE;-18,00;;In attesa',
      ),
      { accountId: checking },
    );

    // The whole answer: the client and the confirmation rely on its shape.
    const none = { id: null, source: 'NONE', ruleId: null };
    const noNotes = { value: null, source: 'NONE', ruleId: null };
    const texts = { time: null, payee: null, notes: null, bankId: null };
    expect(preview).toEqual({
      accountId: checking,
      file: {
        type: 'CSV',
        header: ['Data', 'Descrizione', 'Importo', 'Categoria', 'Stato'],
        firstDate: '2026-10-03',
        lastDate: '2026-10-05',
        hasMoreSheets: false,
      },
      template: {
        choice: 'HEADER_MATCH',
        id: template.id,
        name: 'Everyday bank',
        candidates: [],
        skippedDefault: null,
      },
      samples: [],
      rows: [
        {
          line: 2,
          status: 'NEW',
          isSelected: true,
          cells: [
            '03/10/2026',
            'PAGAMENTO POS ESSELUNGA MILANO 1234',
            '-62,40',
            'Spesa supermercato',
            'Contabilizzato',
          ],
          original: {
            ...texts,
            date: '2026-10-03',
            amount: -6240,
            description: 'PAGAMENTO POS ESSELUNGA MILANO 1234',
            bankCategory: 'Spesa supermercato',
            bookingStatus: 'Contabilizzato',
          },
          problems: [],
          importedPayee: 'ESSELUNGA MILANO',
          payee: {
            id: esselunga,
            name: 'Esselunga',
            source: 'RULE',
            ruleId: rule.id,
          },
          category: {
            id: groceries.categoryId,
            source: 'PAYEE_DEFAULT',
            ruleId: null,
          },
          notes: noNotes,
          notBooked: null,
        },
        {
          line: 3,
          status: 'ERROR',
          isSelected: false,
          cells: [
            '31/02/2026',
            'BAR CENTRALE',
            '-1,20',
            'Ristoranti',
            'Contabilizzato',
          ],
          original: {
            ...texts,
            amount: -120,
            description: 'BAR CENTRALE',
            bankCategory: 'Ristoranti',
            bookingStatus: 'Contabilizzato',
          },
          problems: [{ code: 'DATE_INVALID', field: 'date' }],
          importedPayee: null,
          payee: null,
          category: null,
          notes: null,
          notBooked: null,
        },
        {
          line: 4,
          status: 'NEW',
          isSelected: false,
          cells: [
            '05/10/2026',
            'PAGAMENTO POS LIBRERIA PONTE',
            '-18,00',
            '',
            'In attesa',
          ],
          original: {
            ...texts,
            date: '2026-10-05',
            amount: -1800,
            description: 'PAGAMENTO POS LIBRERIA PONTE',
            bankCategory: null,
            bookingStatus: 'In attesa',
          },
          problems: [],
          importedPayee: 'LIBRERIA PONTE',
          payee: {
            id: null,
            name: 'LIBRERIA PONTE',
            source: 'NEW',
            ruleId: null,
          },
          category: none,
          notes: noNotes,
          notBooked: { bankStatus: 'In attesa' },
        },
      ],
      proposals: { newPayees: [{ name: 'LIBRERIA PONTE', rows: 1 }] },
      unmappedBankCategories: [{ value: 'Ristoranti', rows: 1 }],
      totals: {
        rows: 3,
        emptyRows: 0,
        filteredRows: 0,
        selected: 1,
        notBooked: 1,
        byStatus: { NEW: 2, ERROR: 1, BEFORE_STARTING_BALANCE: 0 },
      },
    });

    // Without the default the mapping of the bank gives it; a rule wins over both.
    await request(ledger.server)
      .patch(`${PAYEES}/${esselunga}`)
      .send({ defaultCategoryId: null })
      .expect(200);
    const row = '03/10/2026;ESSELUNGA;-1,00;spesa SUPERMERCATO;Contabilizzato';
    const file = csv('Data;Descrizione;Importo;Categoria;Stato', row);
    const categoryNow = async (accountId = checking) =>
      (await previewOf(ledger, file, { accountId })).rows[0].category;
    expect(await categoryNow()).toEqual({
      id: supermarket.categoryId,
      source: 'BANK_MAPPING',
      ruleId: null,
    });
    const categorise = await createRule(
      ledger,
      [onPayee(esselunga)],
      [setCategory(groceries.categoryId)],
    );
    expect(await categoryNow()).toEqual({
      id: groceries.categoryId,
      source: 'RULE',
      ruleId: categorise.id,
    });
    const offBudget = await openAccount(ledger, {
      name: 'Pension fund',
      isOnBudget: false,
    });
    expect(await categoryNow(offBudget)).toEqual(none);
  });

  describe('the template', () => {
    const HEADER = { header: ['Date', 'Text', 'Amount'], delimiter: ';' };
    const FILE = csvOfRows(1);
    const templateOf = async (accountId: string, form: object = {}) =>
      (await previewOf(ledger, FILE, { accountId, ...form })).template;

    it('IMP-4, IMP-5: the chosen one, then the default, which two accounts share', async () => {
      const account = await createTemplateOf(ledger, {
        name: 'Fineco account',
        delimiter: ';',
      });
      const card = await createTemplateOf(ledger, {
        name: 'Fineco card',
        delimiter: ';',
        signConvention: 'SIGNED_FLIPPED',
      });
      const cards = [
        await openAccount(ledger, { name: 'Card' }),
        await openAccount(ledger, { name: 'Second card' }),
      ];
      for (const id of cards) await setDefault(id, card.id);

      expect(
        await templateOf(cards[0], { importTemplateId: account.id }),
      ).toMatchObject({ choice: 'CHOSEN', id: account.id });
      for (const accountId of cards) {
        const preview = await previewOf(ledger, FILE, { accountId });
        expect(preview).toMatchObject({
          accountId,
          template: {
            choice: 'ACCOUNT_DEFAULT',
            id: card.id,
            name: 'Fineco card',
          },
          rows: [{ original: { amount: 120 } }],
        });
      }
    });

    it('IMP-16: the one with that header, proposed; none when two have it', async () => {
      const everyday = await createTemplateOf(ledger, HEADER);
      expect(await templateOf(checking)).toMatchObject({
        choice: 'HEADER_MATCH',
        id: everyday.id,
      });
      const flipped = await createTemplateOf(ledger, {
        ...HEADER,
        name: 'Flipped',
        signConvention: 'SIGNED_FLIPPED',
      });
      const preview = await previewOf(ledger, FILE, { accountId: checking });
      expect(preview).toMatchObject({
        template: {
          choice: 'NONE',
          id: null,
          name: null,
          candidates: [
            { id: everyday.id, name: 'Everyday bank' },
            { id: flipped.id, name: 'Flipped' },
          ],
        },
        file: { type: 'CSV', header: [], firstDate: null, lastDate: null },
        rows: [],
        totals: { rows: 0, selected: 0 },
      });
      expect(
        await templateOf(checking, { importTemplateId: flipped.id }),
      ).toMatchObject({ choice: 'CHOSEN' });
    });

    it('a default that cannot read the file gives way, and the user can map it', async () => {
      const old = await createTemplateOf(ledger, {
        name: 'Old',
        columns: {
          hasHeader: true,
          fields: { date: 'Giorno', description: 'Text', amount: 'Amount' },
        },
        delimiter: ';',
      });
      await setDefault(checking, old.id);
      const preview = await previewOf(ledger, FILE, { accountId: checking });
      expect(preview).toMatchObject({
        template: { choice: 'NONE', skippedDefault: 'COLUMNS_NOT_FOUND' },
        rows: [],
      });
      const sample = preview.samples.find(({ delimiter }) => delimiter === ';');
      expect(sample?.rows).toEqual([
        { line: 1, cells: ['Date', 'Text', 'Amount'] },
        { line: 2, cells: ['03/10/2026', 'SHOP 0', '-1,20'] },
      ]);
      // The same file again, with a mapping made from the sample.
      expect(
        await templateOf(checking, { mapping: mappingInput() }),
      ).toMatchObject({ choice: 'MAPPING', id: null, name: null });
    });

    it('of a csv, by its delimiter; one without is not proposed', async () => {
      const { delimiter: _, ...header } = HEADER;
      await createTemplateOf(ledger, { ...header, name: 'For an xlsx' });
      expect(await templateOf(checking)).toMatchObject({ choice: 'NONE' });
      await createTemplateOf(ledger, { ...header, name: 'A', delimiter: ',' });
      const semicolon = await createTemplateOf(ledger, {
        ...HEADER,
        name: 'B',
      });
      expect(await templateOf(checking)).toMatchObject({
        choice: 'HEADER_MATCH',
        id: semicolon.id,
      });
    });
  });

  it('IMP-11: works with the science service down', async () => {
    const science = ledger.app.get<ScienceService, Record<string, () => void>>(
      ScienceService,
    );
    const calls = Object.getOwnPropertyNames(ScienceService.prototype)
      .filter((name) => name !== 'constructor')
      .map((name) =>
        vi.spyOn(science, name).mockImplementation(() => {
          throw new Error('science is down');
        }),
      );
    expect(calls.length).toBeGreaterThan(0);
    await rowsOfTexts({}, 'SHOP');
    for (const call of calls) expect(call).not.toHaveBeenCalled();
  });

  it('IMP-12, IMP-14: counts every row, and flags those before the starting balance', async () => {
    const fineco = await openAccount(ledger, {
      name: 'Fineco',
      date: '2026-03-01',
    });
    const { rows, totals, file } = await previewOf(
      ledger,
      csv(
        'Date;Text;Amount',
        '20/02/2026;BEFORE;-1,00',
        '',
        '01/03/2026;SAME DAY;-1,00',
        ';;',
        '02/03/2026;ZERO;0,00',
      ),
      { accountId: fineco, mapping: mappingInput() },
    );
    expect(
      rows.map(({ line, status, isSelected }) => [line, status, isSelected]),
    ).toEqual([
      [2, 'BEFORE_STARTING_BALANCE', false],
      [4, 'NEW', true],
      [6, 'NEW', true],
    ]);
    expect(totals).toMatchObject({
      rows: 3,
      emptyRows: 2,
      selected: 2,
      byStatus: { NEW: 2, ERROR: 0, BEFORE_STARTING_BALANCE: 1 },
    });
    expect(file).toMatchObject({
      firstDate: '2026-02-20',
      lastDate: '2026-03-02',
    });
  });

  it('IMP-18: the rows not booked yet are deselected, a status never seen before too', async () => {
    const statuses = [
      ...Array<string>(29).fill('Booked'),
      'BOOKED',
      'Pending',
      'On hold',
    ];
    const { rows, totals } = await previewOf(
      ledger,
      csv(
        'Date;Text;Amount;Status',
        ...statuses.map((status) => `03/10/2026;SHOP;-1,20;${status}`),
      ),
      {
        accountId: checking,
        mapping: mappingInput({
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
        }),
      },
    );
    expect(totals).toMatchObject({ rows: 32, selected: 30, notBooked: 2 });
    expect(
      rows
        .slice(-2)
        .map(({ isSelected, notBooked }) => [isSelected, notBooked]),
    ).toEqual([
      [false, { bankStatus: 'Pending' }],
      [false, { bankStatus: 'On hold' }],
    ]);
  });

  it('an xlsx: its rows, its dates, and another sheet with data', async () => {
    const mapping = {
      columns: {
        hasHeader: true,
        fields: {
          date: 'Data',
          description: 'Operazione',
          notes: 'Dettagli',
          amount: 'Importo',
        },
      },
      dateFormat: 'DD/MM/YYYY',
      decimalSeparator: ',',
      signConvention: 'SIGNED',
    };
    const form = { accountId: checking, mapping };
    const example = await previewOf(
      ledger,
      exampleBytes('header-on-row-18.xlsx'),
      form,
    );
    expect(example.file).toMatchObject({ type: 'XLSX', hasMoreSheets: false });
    expect(example.totals.rows).toBe(8);
    expect(example.rows[0]).toMatchObject({
      line: 19,
      original: { date: '2031-05-20' },
      notes: { value: 'Forno Qwerty', source: 'FILE' },
    });
    const header = ['Data', 'Operazione', 'Dettagli', 'Importo'];
    const two = xlsx({
      sheets: [
        { rows: [header, ['03/10/2026', 'BAR', 'x', -1.2]] },
        { rows: [['more']] },
      ],
    });
    expect((await previewOf(ledger, two, form)).file.hasMoreSheets).toBe(true);
  });

  it('a file with only a header row, or with every row filtered: no rows, and nothing wrong', async () => {
    const { columns } = mappingInput();
    for (const [file, filteredRows] of [
      [csv('Date;Text;Amount'), 0],
      [csvOfRows(2), 2],
    ] as const) {
      const preview = await previewOf(ledger, file, {
        accountId: checking,
        mapping: mappingInput({
          columns: { ...columns, filter: { column: 'Text', value: 'Mine' } },
        }),
      });
      expect(preview).toMatchObject({
        file: { header: ['Date', 'Text', 'Amount'], firstDate: null },
        template: { choice: 'MAPPING' },
        rows: [],
        totals: { rows: 0, filteredRows },
      });
    }
  });

  describe('the payees (rules-payees.md)', () => {
    const PREFIXES = { payeePrefixes: ['PAGAMENTO POS', 'ADDEBITO SDD'] };
    const RUL_1 = [
      'PAGAMENTO POS ESSELUNGA MILANO 1234 CARTA *5678 03/10',
      'PAGAMENTO POS ESSELUNGA VIA FARINI 0099 CARTA *5678 17/10',
      'ADDEBITO SDD NETFLIX.COM',
    ];

    it('RUL-1, RUL-2: the imported payees, and the ones the rules give them', async () => {
      for (const [text, name] of [
        ['ESSELUNGA', 'Esselunga'],
        ['NETFLIX', 'Netflix'],
      ]) {
        await createRule(
          ledger,
          [onText('IMPORTED_PAYEE', text)],
          [setPayee(await writePayee(ledger, name))],
        );
      }
      const rows = await rowsOfTexts(PREFIXES, ...RUL_1);
      expect(rows.map((row) => [row.importedPayee, row.payee?.name])).toEqual([
        ['ESSELUNGA MILANO', 'Esselunga'],
        ['ESSELUNGA VIA FARINI', 'Esselunga'],
        ['NETFLIX.COM', 'Netflix'],
      ]);
    });

    it('RUL-3: the payee column wins over the description', async () => {
      const texts = [
        'Esselunga Milano',
        'Bonifico Disposto A Favore Di Condominio Immaginario',
        'Bar 2000',
        '',
      ];
      const { rows } = await previewOf(
        ledger,
        csv(
          'Date;Text;Amount;To',
          ...texts.map(
            (to) => `03/10/2026;PAGAMENTO POS 1234 CARTA *5678;-1,20;${to}`,
          ),
        ),
        {
          accountId: checking,
          mapping: mappingInput({
            columns: {
              hasHeader: true,
              fields: {
                date: 'Date',
                description: 'Text',
                amount: 'Amount',
                payee: 'To',
              },
            },
            payeePrefixes: ['BONIFICO DISPOSTO A FAVORE DI'],
          }),
        },
      );
      expect(rows.map((row) => row.importedPayee)).toEqual([
        'Esselunga Milano',
        'Condominio Immaginario',
        'Bar 2000',
        null,
      ]);
    });

    it('two templates with different wordings, and a generic one', async () => {
      const text = 'ADDEBITO SDD STIPENDIO';
      const [plain] = await rowsOfTexts({}, text);
      const [cleaned] = await rowsOfTexts(PREFIXES, text);
      const [generic] = await rowsOfTexts({ genericTexts: [text] }, text);
      expect(
        [plain, cleaned, generic].map((row) => [
          row.importedPayee,
          row.payee?.source,
        ]),
      ).toEqual([
        [text, 'NEW'],
        ['STIPENDIO', 'NEW'],
        [text, 'NONE'],
      ]);
    });

    it('RUL-4, RUL-7: a payee is found ignoring case, and a new one is only proposed', async () => {
      const esselunga = await writePayee(ledger, 'Esselunga');
      const preview = await previewOf(
        ledger,
        csvOfRows(3, (i) => ['ESSELUNGA', 'BAR CENTRALE', 'Bar Centrale'][i]),
        { accountId: checking, mapping: mappingInput() },
      );
      expect(preview.rows.map(({ payee }) => payee)).toEqual([
        { id: esselunga, name: 'Esselunga', source: 'NAME', ruleId: null },
        { id: null, name: 'BAR CENTRALE', source: 'NEW', ruleId: null },
        { id: null, name: 'BAR CENTRALE', source: 'NEW', ruleId: null },
      ]);
      expect(preview.proposals.newPayees).toEqual([
        { name: 'BAR CENTRALE', rows: 2 },
      ]);
      expect(await ledger.db.payee.count()).toBe(1);
    });

    it('a rule with a condition on the payee sees the one found by name', async () => {
      const esselunga = await writePayee(ledger, 'Esselunga');
      await createRule(ledger, [onPayee(esselunga)], [setNotes('is')]);
      await createRule(
        ledger,
        [onPayee(esselunga, 'IS_NOT')],
        [setNotes('is not')],
      );
      const rows = await rowsOfTexts({}, 'ESSELUNGA', 'COOP');
      expect(rows.map(({ notes }) => notes?.value)).toEqual(['is', 'is not']);
    });

    it('RUL-12: after the payee is deleted no rule sets it, and a new one is proposed', async () => {
      const bar = await writePayee(ledger, 'Bar');
      await createRule(
        ledger,
        [onText('IMPORTED_PAYEE', 'BAR CENTRALE')],
        [setPayee(bar), setNotes('kept')],
      );
      await request(ledger.server)
        .post(`${PAYEES}/${bar}/deletion`)
        .expect(200);
      const [row] = await rowsOfTexts({}, 'BAR CENTRALE');
      expect(row).toMatchObject({
        payee: { id: null, name: 'BAR CENTRALE', source: 'NEW' },
        notes: { value: 'kept' },
      });
    });
  });

  describe('the errors', () => {
    const MAPPED = { mapping: mappingInput() };
    const positions = (amount: number) =>
      mappingInput({
        columns: {
          hasHeader: false,
          fields: { date: 1, description: 2, amount },
        },
        startRow: 1,
      });
    const NO_DELIMITER = mappingInput({ delimiter: undefined });
    const line = `${SECRET};${SECRET}`;

    it.each<[string, Uint8Array, object]>([
      ['EMPTY_FILE', csv(''), MAPPED],
      [
        'NOT_XLSX_NOR_UTF8',
        Buffer.from(`%PDF\u00e8 ${SECRET}`, 'latin1'),
        MAPPED,
      ],
      [
        'OLD_OR_PROTECTED_EXCEL',
        Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), csv(SECRET)]),
        MAPPED,
      ],
      ['UNREADABLE_XLSX', csv(`PK\u0003\u0004${SECRET}`), MAPPED],
      [
        'FILE_TOO_LARGE_INSIDE',
        xlsx({ sheets: [{ rows: [[SECRET.repeat(600_000)]] }] }),
        MAPPED,
      ],
      ['TOO_MANY_ROWS', csv(line, '\n'.repeat(10_001)), MAPPED],
      ['TOO_MANY_CELLS', csv(line, ';'.repeat(250_001)), MAPPED],
      ['QUOTE_NOT_CLOSED', csv(line, `"${SECRET}`), MAPPED],
      ['DELIMITER_MISSING', csv(line), { mapping: NO_DELIMITER }],
      ['COLUMNS_NOT_FOUND', csv(line), MAPPED],
      ['COLUMN_REPEATED', csv(line, 'Date;Text;Amount;Text'), MAPPED],
      ['COLUMN_OUT_OF_RANGE', csv(line), { mapping: positions(9) }],
    ])(
      '%s is a 422 with its code, and nothing of the file is in the answer or in the log',
      async (code, file, form) => {
        const lines = captureLog();
        const res = await sendFile(ledger, file, {
          accountId: checking,
          ...form,
        });
        expect([res.status, res.body]).toMatchObject([422, { error: code }]);
        apiErrorSchema.strict().parse(res.body);
        expect(lines).toContain(`422 ${code} POST ${PREVIEW}`);
        for (const text of [res.text, lines.join('\n')]) {
          expect(text).not.toMatch(/Zanz|Quetz/);
        }
      },
    );

    it('an unexpected one leaves no text of the file in the log', async () => {
      vi.spyOn(
        ledger.app.get(ImportPreviewRepository),
        'payees',
      ).mockRejectedValue(new Error(`no payee for ${SECRET}`));
      const lines = captureLog();
      const res = await sendFile(ledger, csv(line), {
        accountId: checking,
        ...MAPPED,
      }).expect(500);
      expect(res.body).toMatchObject({ error: 'INTERNAL_ERROR' });
      expect(lines.join('\n')).toContain(`500 INTERNAL_ERROR POST ${PREVIEW}`);
      for (const text of [res.text, lines.join('\n')]) {
        expect(text).not.toMatch(/Zanz|Quetz/);
      }
    });

    it('a closed account is a 409 that does not name it', async () => {
      await request(ledger.server)
        .post(`${ACCOUNTS}/${checking}/close`)
        .send({})
        .expect(200);
      const res = await sendFile(ledger, csv(''), {
        accountId: checking,
        ...MAPPED,
      }).expect(409);
      expect(res.body).toMatchObject({ error: 'ACCOUNT_CLOSED' });
      expect(res.text).not.toContain('Checking');
    });

    it('a file in another field, or a form that is not whole, is a 400', async () => {
      const file = csvOfRows(1);
      const form = { accountId: checking, ...MAPPED };
      const messageOf = async (test: ReturnType<typeof sendFile>) => {
        const res = await test.expect(400);
        return apiErrorSchema.parse(res.body).message;
      };
      expect(await messageOf(sendFile(ledger, file, form, 'upload'))).toContain(
        'in the field `file`',
      );
      expect(
        await messageOf(sendFile(ledger, file, { accountId: 'x' })),
      ).toMatch(/^accountId: /);
      expect(
        await messageOf(
          sendFile(ledger, file, { ...form, mapping: `{"${SECRET}` }),
        ),
      ).toBe('mapping: is not valid JSON');
      expect(
        await messageOf(
          sendFile(ledger, file, { ...form, importTemplateId: MISSING_ID }),
        ),
      ).toBe('mapping: cannot be sent with importTemplateId');
      expect(
        await messageOf(
          sendFile(ledger, file, {
            ...form,
            mapping: mappingInput({ signConvention: 'IN_OUT' }),
          }),
        ),
      ).toMatch(/^mapping\.columns\.fields\.in: /);
    });

    it('an id that does not exist is a 422 that names its field', async () => {
      const answer = async (form: object) => {
        const res = await sendFile(ledger, csvOfRows(1), {
          accountId: checking,
          ...form,
        }).expect(422);
        const { error, message } = res.body as Record<string, string>;
        return [error, message.split(':')[0]];
      };
      expect(await answer({ accountId: MISSING_ID })).toEqual([
        'UNKNOWN_ACCOUNT',
        'accountId',
      ]);
      expect(await answer({ importTemplateId: MISSING_ID })).toEqual([
        'UNKNOWN_IMPORT_TEMPLATE',
        'importTemplateId',
      ]);
      const { categoryId } = await createCategory(ledger, 'Food', 'Bar');
      expect(
        await answer({
          mapping: mappingInput({
            categoryMappings: [
              { bankCategory: 'Bar', categoryId },
              { bankCategory: 'Spesa', categoryId: MISSING_ID },
            ],
          }),
        }),
      ).toEqual(['UNKNOWN_CATEGORY', 'mapping.categoryMappings.1.categoryId']);
    });
  });

  describe('the limits, from UPLOAD_MAX_BYTES', () => {
    const MAPPED = { mapping: mappingInput() };
    const MIB = 2 ** 20;
    /** A server set for other files; the limit of the upload itself does not change. */
    const setLimit = (bytes: number) => {
      const config = ledger.app.get(ConfigService);
      const get = config.get.bind(config) as (...args: unknown[]) => unknown;
      vi.spyOn(config, 'get').mockImplementation((...args: unknown[]) =>
        args[0] === 'UPLOAD_MAX_BYTES' ? bytes : get(...args),
      );
    };

    it('takes 1,500 rows and not one more, and 300 with 1 MiB', async () => {
      const form = { accountId: checking, ...MAPPED };
      const refusal = async (count: number) =>
        (await sendFile(ledger, csvOfRows(count), form).expect(422)).body as {
          error: string;
          message: string;
        };
      const { totals } = await previewOf(ledger, csvOfRows(1500), form);
      expect(totals.rows).toBe(1500);
      expect(await refusal(1501)).toMatchObject({
        error: 'TOO_MANY_ROWS',
        message: 'An import takes at most 1500 rows: split the file',
      });
      // The reader counts every row of the file, the empty ones too.
      const res = await sendFile(
        ledger,
        Buffer.concat([csvOfRows(1), Buffer.from('\n'.repeat(10_000))]),
        form,
      ).expect(422);
      expect(res.body).toMatchObject({
        error: 'TOO_MANY_ROWS',
        message:
          'The file has more than 10000 rows, the empty ones included, and an import takes at most 1500: split the file, or remove its empty rows',
      });
      setLimit(MIB);
      expect((await refusal(301)).message).toContain('at most 300 rows');
      await previewOf(ledger, csvOfRows(300), form);
    });

    it('refuses more text than the confirmation could send back', async () => {
      const form = { accountId: checking, ...MAPPED };
      // 1,000 rows of 3 bytes for each character: 3 MB of texts.
      const res = await sendFile(
        ledger,
        csvOfRows(1000, () => '€'.repeat(1000)),
        form,
      ).expect(422);
      expect(res.body).toMatchObject({
        error: 'TOO_MUCH_TEXT',
        message: 'The values of the rows are over 1.5 MiB: split the file',
      });
      await previewOf(
        ledger,
        csvOfRows(1000, () => 'e'.repeat(1000)),
        form,
      );
    });

    it('bounds the answer, whatever the cells that no column reads', async () => {
      // The worst of them: 1,500 rows, each with a text that fills its part of
      // the 1.5 MiB, and 2 MB of characters that JSON writes in six bytes.
      const file = csv(
        'Date;Text;Amount;Other',
        ...Array.from(
          { length: 1500 },
          (_, i) =>
            `03/10/2026;${`${i} `.padEnd(850, 'x')};-1,20;${'\u0001'.repeat(1400)}`,
        ),
      );
      const res = await sendFile(ledger, file, {
        accountId: checking,
        ...MAPPED,
      }).expect(200);
      expect(res.text.length).toBeGreaterThan(5 * MIB);
      expect(res.text.length).toBeLessThan(13 * MIB);
    });
  });

  describe('the load', () => {
    it('asks the database as much for 1,500 rows as for one', async () => {
      const count = async (rows: number) => {
        const lines = captureLog();
        await previewOf(ledger, csvOfRows(rows), {
          accountId: checking,
          mapping: mappingInput(),
        });
        vi.restoreAllMocks();
        return lines.filter((text) => text.startsWith('Query: ')).length;
      };
      await writePayee(ledger, 'Shop 1');
      const one = await count(1);
      expect(one).toBeGreaterThan(0);
      expect(one).toBeLessThan(20);
      expect(await count(1500)).toBe(one);
    });

    it('lets other requests run while slow rules read the rows, and stops them in time', async () => {
      // As in rules-application.e2e-spec.ts: each expression keeps many ways open
      // to match, on texts with no digit, so it reads each to the end.
      const slow = (rule: number, i: number) =>
        `(?:[AEIOU].{${40 + i}}|[LMN].{${50 + i}}| .{${80 + rule}})*[0-9]`;
      const letters = 'abcdefghilmnopqrstuvz ';
      const text = (row: number) =>
        Array.from(
          { length: 500 },
          (_, i) => letters[(i * i + row * (i + 7)) % letters.length],
        ).join('');
      for (let rule = 0; rule < 5; rule++) {
        await createRule(
          ledger,
          Array.from({ length: 20 }, (_, i) =>
            onText('DESCRIPTION', slow(rule, i), 'MATCHES'),
          ),
          [setNotes('x')],
          'ANY',
        );
      }
      // The clock of the service runs ten times faster: its 30 s last 3.
      const real = performance.now.bind(performance);
      const from = real();
      vi.spyOn(performance, 'now').mockImplementation(
        () => from + (real() - from) * 10,
      );
      const started = real();
      let took = 0;
      const long = sendFile(ledger, csvOfRows(1500, text), {
        accountId: checking,
        mapping: mappingInput(),
      }).then((res) => {
        took = real() - started;
        return res;
      });
      // One after the other while the preview runs: none waits for all of it.
      let slowest = 0;
      while (took === 0) {
        const asked = real();
        await request(ledger.server).get('/api/v1/rules').expect(200);
        slowest = Math.max(slowest, real() - asked);
      }
      const res = await long;
      expect([res.status, res.body]).toMatchObject([
        422,
        {
          error: 'RULES_TOO_SLOW',
          message: expect.stringContaining('in 30 seconds') as string,
        },
      ]);
      expect(RULES_MAX_MS).toBe(30_000);
      expect(took).toBeGreaterThanOrEqual(3000);
      expect(slowest).toBeLessThan(took / 2);
    }, 30_000);
  });

  it('is in Swagger as a form, with its limits and the mapping as JSON', async () => {
    const app = await createFullApp();
    try {
      const res = await request(app.getHttpServer()).get('/docs-json');
      const { paths } = res.body as {
        paths: Record<
          string,
          {
            post: {
              requestBody: {
                content: Record<
                  string,
                  {
                    schema: {
                      required: string[];
                      properties: Record<string, object>;
                    };
                  }
                >;
              };
              responses: Record<string, { description: string }>;
            };
          }
        >;
      };
      const { requestBody, responses } = paths[PREVIEW].post;
      const { required, properties } =
        requestBody.content['multipart/form-data'].schema;
      expect(required).toEqual(['file', 'accountId']);
      expect(Object.keys(properties)).toEqual([
        'file',
        'accountId',
        'importTemplateId',
        'mapping',
      ]);
      expect(properties.file).toMatchObject({
        type: 'string',
        format: 'binary',
      });
      expect(JSON.stringify(properties.mapping)).toContain(
        '#/components/schemas/ImportMapping',
      );
      expect(Object.keys(responses)).toEqual([
        '200',
        '400',
        '409',
        '411',
        '413',
        '422',
      ]);
      expect(responses['400'].description).toMatch(/^[^]*one in another field/);
      expect(responses['400'].description.split('is not valid')).toHaveLength(
        2,
      );
      expect(responses['422'].description).toContain('at most 1500 rows');
      expect(responses['422'].description).toContain('over 1.5 MiB');
      expect(res.text).not.toContain('{IMPORT_');
    } finally {
      await app.close();
    }
  });
});
