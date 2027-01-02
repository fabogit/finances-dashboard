import { Logger } from '@nestjs/common';
import {
  createAccount,
  createCategory,
  createGroup,
  createPayee,
  createTemplate,
  createUser,
} from './support/database.js';
import { MISSING_ID } from './support/ids.js';
import {
  csvOfRows,
  mappingInput,
  previewOf,
  sendFile,
} from './support/imports.js';
import {
  createLedgerApp,
  type LedgerApp,
  resetWithFixedUser,
} from './support/ledger.js';
import { openAccount } from './support/transactions.js';

// Another user's ids answer in the preview as ids that do not exist (D-143),
// and no template, payee or rule of another user reads a file (D-48).
describe('Import preview isolation (E2E)', () => {
  let ledger: LedgerApp;
  let checking: string;
  const others = { account: '', template: '', category: '', payee: '' };

  beforeAll(async () => {
    ledger = await createLedgerApp(new Date('2026-11-10T12:00:00.000Z'));
  });

  beforeEach(async () => {
    await resetWithFixedUser(ledger.db);
    checking = await openAccount(ledger, { name: 'Checking' });
    const userId = await createUser(ledger.db);
    others.account = await createAccount(ledger.db, userId, 'Checking');
    others.category = await createCategory(
      ledger.db,
      userId,
      await createGroup(ledger.db, userId, 'Food'),
      'Groceries',
    );
    others.payee = await createPayee(ledger.db, userId, 'Shop');
    others.template = await createTemplate(ledger.db, userId, 'Everyday bank');
    await ledger.db.importTemplate.update({
      where: { id: others.template },
      data: { header: ['Date', 'Text', 'Amount'], delimiter: ';' },
    });
    await ledger.db.rule.create({
      data: {
        userId,
        position: 0,
        conditionsOp: 'ALL',
        conditions: {
          create: {
            field: 'DESCRIPTION',
            operator: 'CONTAINS',
            textValues: ['SHOP'],
          },
        },
        actions: {
          create: { type: 'SET_NOTES', notes: 'Theirs' },
        },
      },
    });
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await ledger.app.close();
    await ledger.db.$disconnect();
  });

  it("answers the same to another user's id and to one that does not exist", async () => {
    const withCategory = (categoryId: string) => ({
      accountId: checking,
      mapping: mappingInput({
        categoryMappings: [{ bankCategory: 'Bar', categoryId }],
      }),
    });
    for (const [code, formOf, id] of [
      [
        'UNKNOWN_ACCOUNT',
        (accountId: string) => ({ accountId }),
        others.account,
      ],
      [
        'UNKNOWN_IMPORT_TEMPLATE',
        (importTemplateId: string) => ({
          accountId: checking,
          importTemplateId,
        }),
        others.template,
      ],
      ['UNKNOWN_CATEGORY', withCategory, others.category],
    ] as const) {
      const theirs = await sendFile(ledger, csvOfRows(1), formOf(id));
      const missing = await sendFile(ledger, csvOfRows(1), formOf(MISSING_ID));
      expect([theirs.status, theirs.body]).toMatchObject([
        422,
        { error: code },
      ]);
      expect({ ...theirs.body, timestamp: '' }).toEqual({
        ...missing.body,
        timestamp: '',
      });
    }
  });

  it("reads a file with no template, payee or rule of another user's", async () => {
    const unmapped = await previewOf(ledger, csvOfRows(1), {
      accountId: checking,
    });
    expect(unmapped.template).toMatchObject({ choice: 'NONE', candidates: [] });
    const { rows } = await previewOf(ledger, csvOfRows(1), {
      accountId: checking,
      mapping: mappingInput(),
    });
    expect(rows).toMatchObject([
      {
        payee: { id: null, name: 'SHOP', source: 'NEW' },
        notes: { value: null, source: 'NONE' },
      },
    ]);
  });
});
