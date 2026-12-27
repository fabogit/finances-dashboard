import { Logger } from '@nestjs/common';
import request from 'supertest';
import { TemplateMissingError } from '../src/modules/import-templates/import-templates.errors.js';
import {
  lockAccountsOf,
  lockTemplate,
} from '../src/modules/import-templates/template-lock.js';
import type { ScopedTransaction } from '../src/modules/payees/payee-lock.js';
import {
  createAccount,
  createCategory,
  createGroup,
  createTemplate,
  createUser,
} from './support/database.js';
import { MISSING_ID } from './support/ids.js';
import {
  createTemplateOf,
  TemplateBody,
  templateInput,
  TEMPLATES,
} from './support/import-templates.js';
import {
  asUser,
  createLedgerApp,
  FIXED_USER_ID,
  LedgerApp,
  resetWithFixedUser,
} from './support/ledger.js';
import { holdRowLock, NO_WAIT_MS } from './support/locks.js';
import { ACCOUNTS, openAccount } from './support/transactions.js';

// Another user's template answers 404 in the path, and in a body it answers
// like one that does not exist, as another user's category does; nothing of the
// other user changes (D-48). Each raw query of the module reads only the rows
// of the user in the context (D-130).
describe('Import templates isolation (E2E)', () => {
  let ledger: LedgerApp;
  let other: string;
  let othersTemplate: string;
  let othersCategory: string;
  let othersAccount: string;

  /** Everything of the other user that a request could touch. */
  const othersRows = async () => {
    const of = { where: { userId: other }, orderBy: { id: 'asc' as const } };
    return {
      templates: await ledger.db.importTemplate.findMany(of),
      mappings: await ledger.db.importTemplateCategoryMapping.findMany(of),
      accounts: await ledger.db.account.findMany(of),
    };
  };

  beforeAll(async () => {
    ledger = await createLedgerApp(new Date('2026-11-10T12:00:00.000Z'));
  });

  beforeEach(async () => {
    await resetWithFixedUser(ledger.db);
    other = await createUser(ledger.db);
    othersCategory = await createCategory(
      ledger.db,
      other,
      await createGroup(ledger.db, other, 'Food'),
      'Groceries',
    );
    othersTemplate = await createTemplate(ledger.db, other, 'Everyday bank');
    await ledger.db.importTemplateCategoryMapping.create({
      data: {
        userId: other,
        templateId: othersTemplate,
        bankCategory: 'Bar',
        categoryId: othersCategory,
      },
    });
    othersAccount = await createAccount(ledger.db, other, 'Checking');
    await ledger.db.account.update({
      where: { id: othersAccount },
      data: { defaultImportTemplateId: othersTemplate },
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

  it.each([
    ['patch', { name: 'Mine' }],
    ['patch', {}],
    ['delete', undefined],
  ] as const)(
    "%s /import-templates/:id with %j answers 404 to another user's template",
    async (method, body) => {
      const before = await othersRows();
      for (const id of [othersTemplate, MISSING_ID]) {
        const client = request(ledger.server);
        const res = await client[method](`${TEMPLATES}/${id}`).send(body);
        expect(res.status).toBe(404);
        expect(res.body).toMatchObject({
          error: 'IMPORT_TEMPLATE_NOT_FOUND',
          message: 'Import template not found',
        });
      }
      expect(await othersRows()).toEqual(before);
    },
  );

  it("answers 422 to another user's category in a mapping, as to a missing one", async () => {
    const before = await othersRows();
    const mine = await createTemplateOf(ledger);
    for (const categoryId of [othersCategory, MISSING_ID]) {
      const categoryMappings = [{ bankCategory: 'Bar', categoryId }];
      for (const res of [
        await request(ledger.server)
          .post(TEMPLATES)
          .send(templateInput({ name: 'New', categoryMappings })),
        await request(ledger.server)
          .patch(`${TEMPLATES}/${mine.id}`)
          .send({ categoryMappings }),
      ]) {
        expect(res.status).toBe(422);
        expect(res.body).toMatchObject({ error: 'UNKNOWN_CATEGORY' });
      }
    }
    expect(await othersRows()).toEqual(before);
  });

  it("answers 422 to another user's template as the default of an account, as to a missing one", async () => {
    const before = await othersRows();
    const accountId = await openAccount(ledger, { name: 'Checking' });
    for (const defaultImportTemplateId of [othersTemplate, MISSING_ID]) {
      const res = await request(ledger.server)
        .patch(`${ACCOUNTS}/${accountId}`)
        .send({ defaultImportTemplateId })
        .expect(422);
      expect(res.body).toMatchObject({
        error: 'UNKNOWN_DEFAULT_IMPORT_TEMPLATE',
      });
    }
    expect(await othersRows()).toEqual(before);
  });

  it("lists, creates, changes and deletes without touching the other user's template of the same name", async () => {
    const before = await othersRows();
    const { id } = await createTemplateOf(ledger);
    const list = await request(ledger.server).get(TEMPLATES).expect(200);
    expect((list.body as TemplateBody[]).map((t) => t.id)).toEqual([id]);
    await request(ledger.server)
      .patch(`${TEMPLATES}/${id}`)
      .send({ delimiter: ';', categoryMappings: [] })
      .expect(200);
    await request(ledger.server).delete(`${TEMPLATES}/${id}`).expect(204);
    expect(await othersRows()).toEqual(before);
  });

  describe('raw queries (D-130)', () => {
    /** Runs `work` in a transaction of the fixed user, and how long it took. */
    const timed = async (work: (tx: ScopedTransaction) => Promise<void>) => {
      const started = Date.now();
      await asUser(ledger, FIXED_USER_ID, (prisma) =>
        prisma.$transaction((tx) => work(tx)),
      );
      return { ms: Date.now() - started };
    };

    it("the template lock neither finds nor waits for another user's template", async () => {
      await holdRowLock(
        ledger.db,
        'ImportTemplate',
        othersTemplate,
        async () => {
          const started = Date.now();
          await expect(
            timed((tx) => lockTemplate(tx, FIXED_USER_ID, othersTemplate)),
          ).rejects.toBeInstanceOf(TemplateMissingError);
          expect(Date.now() - started).toBeLessThan(NO_WAIT_MS);
        },
      );
    });

    it("the lock of the accounts of a template does not wait for another user's account", async () => {
      await holdRowLock(ledger.db, 'Account', othersAccount, async () => {
        const { ms } = await timed((tx) =>
          lockAccountsOf(tx, FIXED_USER_ID, othersTemplate),
        );
        expect(ms).toBeLessThan(NO_WAIT_MS);
      });
    });
  });
});
