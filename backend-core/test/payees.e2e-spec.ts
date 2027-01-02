import { Logger } from '@nestjs/common';
import request from 'supertest';
import { MISSING_ID } from './support/ids.js';
import {
  createLedgerApp,
  FIXED_USER_ID,
  LedgerApp,
  resetWithFixedUser,
} from './support/ledger.js';
import {
  PAYEES,
  readRule,
  writePayeeRule,
  writePayeeTransactions,
} from './support/payees.js';
import {
  createCategory,
  openAccount,
  TransactionBody,
  TRANSACTIONS,
} from './support/transactions.js';

interface PayeeBody {
  id: string;
  name: string;
  defaultCategoryId: string | null;
  createdAt: string;
  updatedAt: string;
}

// The examples of the payees (documents/flows/rules-payees.md), on the real
// application; the rules are written at the data level
// (test/support/payees.ts).
describe('Payees (E2E)', () => {
  let ledger: LedgerApp;

  const post = (path: string, body: object = {}) =>
    request(ledger.server).post(`${PAYEES}${path}`).send(body);
  const patch = (id: string, body: object) =>
    request(ledger.server).patch(`${PAYEES}/${id}`).send(body);
  const list = async (): Promise<PayeeBody[]> =>
    (await request(ledger.server).get(PAYEES).expect(200)).body as PayeeBody[];

  /** Creates a payee through the API and answers it. */
  const payee = async (
    name: string,
    defaultCategoryId?: string,
  ): Promise<PayeeBody> =>
    (await post('', { name, defaultCategoryId }).expect(201)).body as PayeeBody;

  beforeAll(async () => {
    ledger = await createLedgerApp(new Date('2026-11-10T12:00:00.000Z'));
  });

  beforeEach(async () => {
    await resetWithFixedUser(ledger.db);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await ledger.app.close();
    await ledger.db.$disconnect();
  });

  describe('list, create and change', () => {
    it('creates a payee, with the name trimmed and no default category', async () => {
      const body = await payee('  Esselunga ');

      expect(body).toEqual({
        id: expect.any(String) as string,
        name: 'Esselunga',
        defaultCategoryId: null,
        createdAt: expect.any(String) as string,
        updatedAt: expect.any(String) as string,
      });
      expect(
        await ledger.db.payee.findUniqueOrThrow({ where: { id: body.id } }),
      ).toMatchObject({
        userId: FIXED_USER_ID,
        name: 'Esselunga',
        nameKey: 'esselunga',
      });
    });

    it('lists the payees by name, ignoring case', async () => {
      for (const name of ['netflix', 'Bar Centrale', 'Esselunga']) {
        await payee(name);
      }
      expect((await list()).map((p) => p.name)).toEqual([
        'Bar Centrale',
        'Esselunga',
        'netflix',
      ]);
    });

    it('takes a default category, changes it and clears it', async () => {
      const { categoryId: groceries } = await createCategory(
        ledger,
        'Food',
        'Groceries',
      );
      const { categoryId: bar } = await createCategory(ledger, 'Food', 'Bar');
      const { id } = await payee('Esselunga', groceries);
      expect((await list())[0].defaultCategoryId).toBe(groceries);

      for (const defaultCategoryId of [bar, null]) {
        const res = await patch(id, { defaultCategoryId }).expect(200);
        expect(res.body).toMatchObject({
          name: 'Esselunga',
          defaultCategoryId,
        });
      }
    });

    it('RUL-7: refuses a name that differs only by case or surrounding spaces', async () => {
      await payee('Esselunga');
      const other = await payee('Coop');

      for (const res of [
        await post('', { name: 'esselunga ' }).expect(409),
        await patch(other.id, { name: ' ESSELUNGA' }).expect(409),
      ]) {
        expect(res.body).toMatchObject({ error: 'PAYEE_NAME_TAKEN' });
      }
      expect((await list()).map((p) => p.name)).toEqual(['Coop', 'Esselunga']);
    });

    it('RUL-7: changes the case of its own name', async () => {
      const { id } = await payee('esselunga');
      const res = await patch(id, { name: 'Esselunga' }).expect(200);
      expect(res.body).toMatchObject({ id, name: 'Esselunga' });
    });

    it('changes nothing with an empty body, not even updatedAt', async () => {
      const before = await payee('Esselunga');
      const res = await patch(before.id, {}).expect(200);
      expect(res.body).toEqual(before);
    });

    it.each([
      [{}],
      [{ name: '  ' }],
      [{ name: 'x'.repeat(101) }],
      [{ name: 'a\u0000b' }],
      [{ name: null }],
      [{ name: 'Coop', defaultCategoryId: 'nope' }],
    ])('refuses %j with 400', async (body) => {
      await post('', body).expect(400);
      expect(await list()).toEqual([]);
    });

    it('answers 422 to a default category that does not exist, 404 to a payee that does not', async () => {
      const { id } = await payee('Coop');
      for (const res of [
        await post('', {
          name: 'Esselunga',
          defaultCategoryId: MISSING_ID,
        }).expect(422),
        await patch(id, { defaultCategoryId: MISSING_ID }).expect(422),
      ]) {
        expect(res.body).toMatchObject({
          error: 'UNKNOWN_DEFAULT_CATEGORY',
          message: 'defaultCategoryId: no category of the user has this id',
        });
      }
      const missing = await patch(MISSING_ID, { name: 'X' }).expect(404);
      expect(missing.body).toMatchObject({ error: 'PAYEE_NOT_FOUND' });
      expect(await list()).toHaveLength(1);
    });
  });

  /** Every row a merge or a deletion could write, to prove that none was. */
  const everything = async () => ({
    payees: await ledger.db.payee.findMany({ orderBy: { id: 'asc' } }),
    transactions: await ledger.db.transaction.findMany({
      orderBy: { id: 'asc' },
    }),
    references: await ledger.db.ruleConditionReference.findMany({
      orderBy: { id: 'asc' },
    }),
    actions: await ledger.db.ruleAction.findMany({ orderBy: { id: 'asc' } }),
  });

  const codeOf = (res: request.Response) =>
    (res.body as { error: string }).error;

  describe('merge', () => {
    it('RUL-11: previews the counts, then moves the transactions and the rules', async () => {
      const { categoryId: groceries } = await createCategory(
        ledger,
        'Food',
        'Groceries',
      );
      const { categoryId: utilities } = await createCategory(
        ledger,
        'Home',
        'Utilities',
      );
      const esselunga = (await payee('Esselunga', groceries)).id;
      const spa = (await payee('ESSELUNGA SPA', utilities)).id;
      const accountId = await openAccount(ledger, { name: 'Checking' });
      const moved = await writePayeeTransactions(ledger, {
        accountId,
        payeeId: spa,
        count: 12,
      });
      const sets = await writePayeeRule(ledger, { setsPayee: spa });
      const tests = await writePayeeRule(ledger, {
        tests: { operator: 'IS', payeeIds: [spa] },
        setsNotes: 'Big shopping',
      });
      const before = await everything();
      const expected = {
        payeeId: spa,
        targetPayeeId: esselunga,
        counts: {
          transactions: 12,
          rules: 2,
          ruleConditions: 1,
          ruleActions: 1,
        },
        defaultCategoryId: groceries,
      };

      const preview = await post(`/${spa}/merge/preview`, {
        targetPayeeId: esselunga,
      }).expect(200);

      expect(preview.body).toEqual(expected);
      expect(await everything()).toEqual(before);

      const res = await post(`/${spa}/merge`, {
        targetPayeeId: esselunga,
      }).expect(200);

      expect(res.body).toEqual(expected);
      expect(
        await ledger.db.transaction.count({
          where: { id: { in: moved }, payeeId: esselunga },
        }),
      ).toBe(12);
      expect((await readRule(ledger.db, sets)).actions).toEqual([
        { type: 'SET_PAYEE', payeeId: esselunga, notes: null },
      ]);
      expect((await readRule(ledger.db, tests)).conditions).toEqual([
        { operator: 'IS', payeeIds: [esselunga] },
      ]);
      expect(await list()).toEqual([
        expect.objectContaining({
          id: esselunga,
          defaultCategoryId: groceries,
        }),
      ]);
    });

    it('RUL-11: gives the target the default category only when it has none', async () => {
      const { categoryId } = await createCategory(ledger, 'Food', 'Groceries');
      const target = await payee('Esselunga');
      const source = await payee('ESSELUNGA SPA', categoryId);

      for (const path of ['merge/preview', 'merge']) {
        const res = await post(`/${source.id}/${path}`, {
          targetPayeeId: target.id,
        }).expect(200);
        expect(res.body).toMatchObject({ defaultCategoryId: categoryId });
      }

      expect(await list()).toEqual([
        expect.objectContaining({
          id: target.id,
          defaultCategoryId: categoryId,
        }),
      ]);
    });

    it('leaves the target as it is, updatedAt included, when it takes no default', async () => {
      const target = await payee('Esselunga');
      const source = await payee('ESSELUNGA SPA');
      await post(`/${source.id}/merge`, { targetPayeeId: target.id }).expect(
        200,
      );
      expect(await list()).toEqual([target]);
    });

    it('keeps the target once in a list that already holds it', async () => {
      const target = (await payee('Esselunga')).id;
      const source = (await payee('ESSELUNGA SPA')).id;
      const coop = (await payee('Coop')).id;
      const both = await writePayeeRule(ledger, {
        tests: { operator: 'ONE_OF', payeeIds: [source, target, coop] },
      });
      const one = await writePayeeRule(ledger, {
        tests: { operator: 'NOT_ONE_OF', payeeIds: [source, coop] },
      });

      const res = await post(`/${source}/merge`, {
        targetPayeeId: target,
      }).expect(200);

      expect(res.body).toMatchObject({
        counts: {
          transactions: 0,
          rules: 2,
          ruleConditions: 2,
          ruleActions: 0,
        },
      });
      expect((await readRule(ledger.db, both)).conditions).toEqual([
        { operator: 'ONE_OF', payeeIds: [target, coop].toSorted() },
      ]);
      expect((await readRule(ledger.db, one)).conditions).toEqual([
        { operator: 'NOT_ONE_OF', payeeIds: [target, coop].toSorted() },
      ]);
    });

    it('counts once a rule that both tests and sets the payee', async () => {
      const target = (await payee('Esselunga')).id;
      const source = (await payee('ESSELUNGA SPA')).id;
      await writePayeeRule(ledger, {
        tests: { operator: 'IS', payeeIds: [source] },
        setsPayee: source,
      });
      for (const path of ['merge/preview', 'merge']) {
        const res = await post(`/${source}/${path}`, {
          targetPayeeId: target,
        }).expect(200);
        expect(res.body).toMatchObject({
          counts: { rules: 1, ruleConditions: 1, ruleActions: 1 },
        });
      }
    });

    it.each(['merge/preview', 'merge'])(
      'refuses a wrong target and a missing payee: POST /payees/:id/%s',
      async (path) => {
        const { id } = await payee('Esselunga');
        const before = await everything();

        const self = await post(`/${id}/${path}`, { targetPayeeId: id });
        expect([self.status, codeOf(self)]).toEqual([
          422,
          'MERGE_TARGET_IS_SELF',
        ]);
        const unknown = await post(`/${id}/${path}`, {
          targetPayeeId: MISSING_ID,
        });
        expect([unknown.status, codeOf(unknown)]).toEqual([
          422,
          'UNKNOWN_MERGE_TARGET',
        ]);
        const missing = await post(`/${MISSING_ID}/${path}`, {
          targetPayeeId: id,
        });
        expect([missing.status, codeOf(missing)]).toEqual([
          404,
          'PAYEE_NOT_FOUND',
        ]);
        // A client that forgets the target never deletes the payee.
        for (const body of [{}, { targetPayeeId: null }]) {
          await post(`/${id}/${path}`, body).expect(400);
        }
        expect(await everything()).toEqual(before);
      },
    );
  });

  describe('deletion', () => {
    it('RUL-12: previews the counts, then clears the transactions and updates the rules', async () => {
      const bar = (await payee('Bar Centrale')).id;
      const roma = (await payee('Caffè Roma')).id;
      const accountId = await openAccount(ledger, { name: 'Checking' });
      const ids = await writePayeeTransactions(ledger, {
        accountId,
        payeeId: bar,
        count: 8,
        importedPayee: 'BAR CENTRALE',
      });
      const sets = await writePayeeRule(ledger, { setsPayee: bar });
      const tests = await writePayeeRule(ledger, {
        tests: { operator: 'IS', payeeIds: [bar] },
        setsNotes: 'Bar',
      });
      const oneOf = await writePayeeRule(ledger, {
        tests: { operator: 'ONE_OF', payeeIds: [bar, roma] },
        setsNotes: 'Breakfast',
      });
      const before = await everything();
      const counts = {
        transactions: 8,
        rules: 3,
        ruleConditions: 2,
        ruleActions: 1,
      };
      const warnings = [
        'RULE_ACTIONS_REMOVED',
        'RULES_LEFT_WITHOUT_ACTIONS',
        'CONDITIONS_ON_DELETED_PAYEE',
      ];

      const preview = await post(`/${bar}/deletion/preview`).expect(200);

      expect(preview.body).toEqual({
        payeeId: bar,
        counts,
        warnings: [...warnings, 'MERGE_SUGGESTED'],
      });
      expect(await everything()).toEqual(before);

      const res = await post(`/${bar}/deletion`).expect(200);

      expect(res.body).toEqual({ payeeId: bar, counts, warnings });
      expect(
        await ledger.db.transaction.count({
          where: {
            id: { in: ids },
            payeeId: null,
            importedPayee: 'BAR CENTRALE',
          },
        }),
      ).toBe(8);
      expect((await readRule(ledger.db, sets)).actions).toEqual([]);
      expect(await readRule(ledger.db, tests)).toEqual({
        conditions: [{ operator: 'IS', payeeIds: [] }],
        actions: [{ type: 'SET_NOTES', payeeId: null, notes: 'Bar' }],
      });
      expect((await readRule(ledger.db, oneOf)).conditions).toEqual([
        { operator: 'ONE_OF', payeeIds: [roma] },
      ]);
      expect((await list()).map((p) => p.id)).toEqual([roma]);
    });

    it('warns only about what it removes', async () => {
      const bar = (await payee('Bar Centrale')).id;
      const roma = (await payee('Caffè Roma')).id;
      await writePayeeRule(ledger, {
        tests: { operator: 'ONE_OF', payeeIds: [bar, roma] },
        setsPayee: bar,
        setsNotes: 'Breakfast',
      });
      const res = await post(`/${bar}/deletion`).expect(200);
      expect(res.body).toMatchObject({ warnings: ['RULE_ACTIONS_REMOVED'] });
    });

    it('deletes a payee nothing points to, with no warning', async () => {
      const { id } = await payee('Bar Centrale');
      const empty = {
        payeeId: id,
        counts: {
          transactions: 0,
          rules: 0,
          ruleConditions: 0,
          ruleActions: 0,
        },
        warnings: [],
      };
      expect((await post(`/${id}/deletion/preview`).expect(200)).body).toEqual(
        empty,
      );
      expect((await post(`/${id}/deletion`).expect(200)).body).toEqual(empty);
      expect(await list()).toEqual([]);
      const again = await post(`/${id}/deletion`).expect(404);
      expect(codeOf(again)).toBe('PAYEE_NOT_FOUND');
    });
  });

  it('merges and deletes a payee of a closed account', async () => {
    const target = (await payee('Esselunga')).id;
    const source = (await payee('ESSELUNGA SPA')).id;
    const accountId = await openAccount(ledger, { name: 'Old' });
    const [id] = await writePayeeTransactions(ledger, {
      accountId,
      payeeId: source,
      count: 1,
    });
    await ledger.db.account.update({
      where: { id: accountId },
      data: { closedAt: new Date('2026-11-09T10:00:00Z') },
    });
    const payeeOf = async () =>
      (
        (await request(ledger.server).get(`${TRANSACTIONS}/${id}`).expect(200))
          .body as TransactionBody
      ).payeeId;

    await post(`/${source}/merge`, { targetPayeeId: target }).expect(200);
    expect(await payeeOf()).toBe(target);
    await post(`/${target}/deletion`).expect(200);
    expect(await payeeOf()).toBeNull();
  });

  it('never writes the name of a payee in the message of a refused request, nor in the log', async () => {
    const lines: string[] = [];
    vi.spyOn(Logger.prototype, 'warn').mockImplementation((...args) => {
      lines.push(args.map(String).join(' '));
    });
    const { id } = await payee('Quetzalcoatl');
    const other = await payee('Zanzibar');

    const refused = [
      await post('', { name: 'quetzalcoatl' }).expect(409),
      await patch(other.id, { name: 'QUETZALCOATL' }).expect(409),
      await post('', { name: `Quetzalcoatl${'x'.repeat(100)}` }).expect(400),
      await post('', {
        name: 'Quetzalcoatl 2',
        defaultCategoryId: MISSING_ID,
      }).expect(422),
      await patch(MISSING_ID, { name: 'Quetzalcoatl 3' }).expect(404),
      await post(`/${id}/merge`, { targetPayeeId: id }).expect(422),
      await post(`/${id}/merge`, { targetPayeeId: MISSING_ID }).expect(422),
      await post(`/${MISSING_ID}/deletion`).expect(404),
    ];

    expect(lines).toHaveLength(refused.length);
    for (const text of [...lines, ...refused.map((res) => res.text)]) {
      expect(text).not.toMatch(/quetzalcoatl|zanzibar/i);
    }
  });
});
