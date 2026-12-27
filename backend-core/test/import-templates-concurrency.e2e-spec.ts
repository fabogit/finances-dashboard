import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import request from 'supertest';
import {
  BUSY_RETRY_AFTER_SECONDS,
  ROW_LOCK_TIMEOUT_MS,
} from '../src/common/row-lock.js';
import { holdUncommittedWrite } from './support/categories.js';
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
import { holdRowLock, lockWaiters, send, settled } from './support/locks.js';
import {
  ACCOUNTS,
  createCategory,
  openAccount,
} from './support/transactions.js';

// A write of a template locks the categories of its mappings, then the
// template; a deletion locks the accounts that use it first. A mapping, or the
// choice of a default template, written meanwhile is moved or cleared with
// the rest, or refused, never lost (import.md § Concurrent writes).
describe('Import templates under concurrent writes (E2E)', () => {
  let ledger: LedgerApp;
  let groceries: string;
  let bars: string;

  const patchTemplate = (id: string, body: object) =>
    send(request(ledger.server).patch(`${TEMPLATES}/${id}`).send(body));
  const deleteTemplate = (id: string) =>
    send(request(ledger.server).delete(`${TEMPLATES}/${id}`));
  const choose = (accountId: string, defaultImportTemplateId: string) =>
    send(
      request(ledger.server)
        .patch(`${ACCOUNTS}/${accountId}`)
        .send({ defaultImportTemplateId }),
    );
  const deleteCategory = (id: string, targetCategoryId: string | null) =>
    send(
      request(ledger.server)
        .post(`/api/v1/categories/${id}/deletion`)
        .send({ targetCategoryId }),
    );

  const mappingsOf = (templateId: string) =>
    ledger.db.importTemplateCategoryMapping.findMany({
      where: { templateId },
      select: { bankCategory: true, categoryId: true },
      orderBy: { bankCategory: 'asc' },
    });
  const defaultOf = async (id: string) =>
    (await ledger.db.account.findUniqueOrThrow({ where: { id } }))
      .defaultImportTemplateId;
  const templates = () => ledger.db.importTemplate.count();

  beforeAll(async () => {
    ledger = await createLedgerApp(new Date('2026-11-10T12:00:00.000Z'));
  });

  beforeEach(async () => {
    await resetWithFixedUser(ledger.db);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    groceries = (await createCategory(ledger, 'Food', 'Groceries')).categoryId;
    bars = (await createCategory(ledger, 'Food', 'Bars')).categoryId;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await ledger.app.close();
    await ledger.db.$disconnect();
  });

  describe('a mapping written while its category is being deleted (D-141)', () => {
    it('is moved to the target when the mapping comes first', async () => {
      const { id } = await createTemplateOf(ledger);
      let patched: Promise<request.Response> | undefined;
      let deleted: Promise<request.Response> | undefined;
      // The change holds the category and waits for the template.
      await holdRowLock(ledger.db, 'ImportTemplate', id, async () => {
        patched = patchTemplate(id, {
          categoryMappings: [{ bankCategory: 'Bar', categoryId: bars }],
        });
        expect(await lockWaiters(ledger.db, 1)).toBe(1);
        deleted = deleteCategory(bars, groceries);
        expect(await lockWaiters(ledger.db, 2)).toBe(2);
      });
      expect((await settled(patched)).status).toBe(200);
      const deletion = await settled(deleted);
      expect(deletion.status).toBe(200);
      expect(deletion.body).toMatchObject({ counts: { templateMappings: 1 } });
      expect(await mappingsOf(id)).toEqual([
        { bankCategory: 'Bar', categoryId: groceries },
      ]);
    });

    it('is refused with 422 when the deletion comes first, in a change and in a creation', async () => {
      const { id } = await createTemplateOf(ledger, {
        categoryMappings: [{ bankCategory: 'Bar', categoryId: bars }],
      });
      const [mapping] =
        await ledger.db.importTemplateCategoryMapping.findMany();
      const categoryMappings = [{ bankCategory: 'Pub', categoryId: bars }];
      let deleted: Promise<request.Response> | undefined;
      let writes: Promise<request.Response>[] = [];
      // The deletion holds the category and waits for the mapping it moves.
      await holdRowLock(
        ledger.db,
        'ImportTemplateCategoryMapping',
        mapping.id,
        async () => {
          deleted = deleteCategory(bars, groceries);
          expect(await lockWaiters(ledger.db, 1)).toBe(1);
          writes = [
            patchTemplate(id, { categoryMappings }),
            send(
              request(ledger.server)
                .post(TEMPLATES)
                .send(templateInput({ name: 'New', categoryMappings })),
            ),
          ];
          expect(await lockWaiters(ledger.db, 3)).toBe(3);
        },
      );
      expect((await settled(deleted)).status).toBe(200);
      for (const res of await Promise.all(writes)) {
        expect(res.status).toBe(422);
        expect(res.body).toMatchObject({ error: 'UNKNOWN_CATEGORY' });
      }
      expect(await mappingsOf(id)).toEqual([
        { bankCategory: 'Bar', categoryId: groceries },
      ]);
      expect(await templates()).toBe(1);
    });
  });

  describe('a template deleted while an account chooses it', () => {
    it('starts over and clears the account that chose it first', async () => {
      const { id } = await createTemplateOf(ledger);
      const accountId = await openAccount(ledger, { name: 'Checking' });
      let deleted: Promise<request.Response> | undefined;
      await holdUncommittedWrite(
        ledger.db,
        (tx) =>
          tx.account.update({
            where: { id: accountId },
            data: { defaultImportTemplateId: id },
          }),
        async () => {
          deleted = deleteTemplate(id);
          expect(await lockWaiters(ledger.db, 1)).toBe(1);
        },
      );
      expect((await settled(deleted)).status).toBe(204);
      expect(await defaultOf(accountId)).toBeNull();
      expect(await templates()).toBe(0);
    });

    it('refuses with 422 the account that chooses it after', async () => {
      const { id } = await createTemplateOf(ledger);
      const accountId = await openAccount(ledger, { name: 'Checking' });
      let chosen: Promise<request.Response> | undefined;
      await holdUncommittedWrite(
        ledger.db,
        (tx) => tx.importTemplate.delete({ where: { id } }),
        async () => {
          chosen = choose(accountId, id);
          expect(await lockWaiters(ledger.db, 1)).toBe(1);
        },
      );
      const res = await settled(chosen);
      expect(res.status).toBe(422);
      expect(res.body).toMatchObject({
        error: 'UNKNOWN_DEFAULT_IMPORT_TEMPLATE',
      });
      expect(await defaultOf(accountId)).toBeNull();
    });

    it('locks the accounts that use it in order of id, whatever the order of their rows (D-166)', async () => {
      const { id } = await createTemplateOf(ledger);
      const opened = [
        await openAccount(ledger, { name: 'Checking' }),
        await openAccount(ledger, { name: 'Deposit' }),
      ];
      const [first, second] = opened.toSorted();
      // Written last to first, so that a scan finds the second one before.
      for (const accountId of [second, first]) {
        await choose(accountId, id);
      }
      let deleted: Promise<request.Response> | undefined;
      await holdRowLock(
        ledger.db,
        Prisma.ModelName.Account,
        first,
        async () => {
          deleted = deleteTemplate(id);
          expect(await lockWaiters(ledger.db, 1)).toBe(1);
          // It waits for the first and holds nothing else yet.
          const free = await ledger.db.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "Account" WHERE "id" = ${second}::uuid
          FOR UPDATE SKIP LOCKED`;
          expect(free).toEqual([{ id: second }]);
        },
      );
      expect((await settled(deleted)).status).toBe(204);
      expect(await Promise.all(opened.map(defaultOf))).toEqual([null, null]);
    });

    it('gives up with 503 when a second account chooses it while it starts over', async () => {
      const { id } = await createTemplateOf(ledger);
      const first = await openAccount(ledger, { name: 'Checking' });
      const second = await openAccount(ledger, { name: 'Savings' });
      const setDefault = (accountId: string) => ({
        where: { id: accountId },
        data: { defaultImportTemplateId: id },
      });
      let deleted: Promise<request.Response> | undefined;
      let firstHeld: Promise<void> | undefined;
      let secondChosen: Promise<void> | undefined;
      await holdUncommittedWrite(
        ledger.db,
        (tx) => tx.account.update(setDefault(first)),
        async () => {
          deleted = deleteTemplate(id);
          expect(await lockWaiters(ledger.db, 1)).toBe(1);
          // Queued on the first account: it stops the second attempt there
          // until the second account has chosen the template too. FOR NO KEY
          // UPDATE, so that the foreign key can still read the account and
          // refuse the first attempt.
          const lockFirst = (tx: Prisma.TransactionClient) =>
            tx.$queryRaw`SELECT 1 FROM "Account" WHERE "id" = ${first}::uuid FOR NO KEY UPDATE`;
          firstHeld = holdUncommittedWrite(ledger.db, lockFirst, async () => {
            expect(await lockWaiters(ledger.db, 1)).toBe(1);
            await new Promise<void>((resolve, reject) => {
              secondChosen = holdUncommittedWrite(
                ledger.db,
                (tx) => tx.account.update(setDefault(second)),
                async () => {
                  resolve();
                  await firstHeld;
                  expect(await lockWaiters(ledger.db, 1)).toBe(1);
                },
              );
              secondChosen.catch(reject);
            });
          });
          expect(await lockWaiters(ledger.db, 2)).toBe(2);
        },
      );
      await firstHeld;
      await secondChosen;
      const res = await settled(deleted);
      expect(res.status).toBe(503);
      expect(res.body).toMatchObject({ error: 'IMPORT_TEMPLATE_BUSY' });
      expect(await defaultOf(first)).toBe(id);
      expect(await defaultOf(second)).toBe(id);
      expect(await templates()).toBe(1);
    });
  });

  it('checks each of two changes on what the other left', async () => {
    const { id } = await createTemplateOf(ledger);
    let changes: Promise<request.Response>[] = [];
    await holdRowLock(ledger.db, 'ImportTemplate', id, async () => {
      changes = [
        patchTemplate(id, { header: ['Date', 'Text', 'Amount'] }),
        patchTemplate(id, {
          columns: {
            hasHeader: true,
            fields: { date: 'Date', description: 'Text', amount: 'Total' },
          },
        }),
      ];
      expect(await lockWaiters(ledger.db, 2)).toBe(2);
    });
    const answers = await Promise.all(changes);
    expect(answers.map((res) => res.status).toSorted((a, b) => a - b)).toEqual([
      200, 422,
    ]);
    const list = await request(ledger.server).get(TEMPLATES).expect(200);
    const [{ header, columns }] = list.body as TemplateBody[];
    expect(header.length === 0 || columns.fields.amount === 'Amount').toBe(
      true,
    );
  });

  // Two mappings on one category: the deletion of the category changes them in
  // one order, a write of the template may take them in the other. The database
  // aborts the one that waited longer, which must answer 503, never 500.
  it.each([
    [
      'the deletion of the category',
      () => deleteCategory(bars, groceries),
      'CATEGORY_BUSY',
    ],
    [
      'the deletion of the template',
      (id: string) => deleteTemplate(id),
      'IMPORT_TEMPLATE_BUSY',
    ],
    [
      'the change of the mappings',
      (id: string) => patchTemplate(id, { categoryMappings: [] }),
      'IMPORT_TEMPLATE_BUSY',
    ],
  ] as const)(
    'answers 503 to %s when the database aborts it to break a deadlock',
    async (_, write, code) => {
      const { id } = await createTemplateOf(ledger, {
        categoryMappings: [
          { bankCategory: 'Bar', categoryId: bars },
          { bankCategory: 'Pub', categoryId: bars },
        ],
      });
      const mappings = await ledger.db.importTemplateCategoryMapping.findMany({
        orderBy: { bankCategory: 'asc' },
      });
      const before = await mappingsOf(id);
      let written: Promise<request.Response> | undefined;
      await ledger.db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT 1 FROM "ImportTemplateCategoryMapping" WHERE "id" = ${mappings[1].id}::uuid FOR UPDATE`;
          written = write(id);
          expect(await lockWaiters(ledger.db, 1)).toBe(1);
          await tx.$queryRaw`SELECT 1 FROM "ImportTemplateCategoryMapping" WHERE "id" = ${mappings[0].id}::uuid FOR UPDATE`;
        },
        { timeout: ROW_LOCK_TIMEOUT_MS * 2 },
      );
      const res = await settled(written);
      expect(res.status).toBe(503);
      expect(res.body).toMatchObject({ error: code });
      expect(await mappingsOf(id)).toEqual(before);
    },
  );

  it(
    'waits no longer than the lock timeout, then answers 503 and writes nothing',
    async () => {
      const { id } = await createTemplateOf(ledger);
      const accountId = await openAccount(ledger, { name: 'Checking' });
      const busyAccount = await openAccount(ledger, { name: 'Savings' });
      const answers: Promise<request.Response>[] = [];
      const holdMs = ROW_LOCK_TIMEOUT_MS * 3;
      await holdRowLock(
        ledger.db,
        'ImportTemplate',
        id,
        () =>
          holdRowLock(
            ledger.db,
            'Category',
            bars,
            () =>
              holdRowLock(
                ledger.db,
                'Account',
                busyAccount,
                async () => {
                  const categoryMappings = [
                    { bankCategory: 'Bar', categoryId: bars },
                  ];
                  answers.push(
                    patchTemplate(id, { name: 'Other' }),
                    deleteTemplate(id),
                    send(
                      request(ledger.server)
                        .post(TEMPLATES)
                        .send(templateInput({ name: 'New', categoryMappings })),
                    ),
                    choose(accountId, id),
                    send(
                      request(ledger.server)
                        .patch(`${ACCOUNTS}/${busyAccount}`)
                        .send({ name: 'Other' }),
                    ),
                  );
                  await Promise.all(answers);
                },
                holdMs,
              ),
            holdMs,
          ),
        holdMs,
      );
      const settledAnswers = await Promise.all(answers);
      expect(
        settledAnswers.map((res) => [
          res.status,
          (res.body as { error: string }).error,
          res.headers['retry-after'],
        ]),
      ).toEqual(
        [
          'IMPORT_TEMPLATE_BUSY',
          'IMPORT_TEMPLATE_BUSY',
          'IMPORT_TEMPLATE_BUSY',
          'ACCOUNT_BUSY',
          'ACCOUNT_BUSY',
        ].map((code) => [503, code, String(BUSY_RETRY_AFTER_SECONDS)]),
      );
      expect(await templates()).toBe(1);
      expect(await defaultOf(accountId)).toBeNull();
    },
    ROW_LOCK_TIMEOUT_MS * 4,
  );
});
