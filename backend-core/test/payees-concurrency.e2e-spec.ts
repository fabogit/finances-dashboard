import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import request from 'supertest';
import { toDbDate } from '../src/common/calendar-date.js';
import {
  BUSY_RETRY_AFTER_SECONDS,
  ROW_LOCK_TIMEOUT_MS,
} from '../src/common/row-lock.js';
import { holdUncommittedWrite } from './support/categories.js';
import { sqlStateOf } from './support/database.js';
import { testId } from './support/ids.js';
import {
  createLedgerApp,
  FIXED_USER_ID,
  LedgerApp,
  resetWithFixedUser,
} from './support/ledger.js';
import {
  holdRowLock,
  lockWaiters,
  NO_WAIT_MS,
  send,
  settled,
} from './support/locks.js';
import {
  PAYEES,
  readRule,
  writePayeeRule,
  writePayeeTransactions,
} from './support/payees.js';
import {
  createCategory,
  openAccount,
  TRANSACTIONS,
  TRANSFERS,
  writePayee,
} from './support/transactions.js';

const userId = FIXED_USER_ID;

// A confirmed merge or deletion locks the categories it needs, then the
// payees, then the transactions of the payee, before it writes: a write that
// points to the payee meanwhile is moved with the rest, or fails after it,
// never lost, and nothing deadlocks (rules-payees.md § Concurrent writes).
describe('Payees under concurrent writes (E2E)', () => {
  let ledger: LedgerApp;

  const post = (url: string, body: object = {}) =>
    request(ledger.server).post(url).send(body);
  const merge = (id: string, targetPayeeId: string) =>
    post(`${PAYEES}/${id}/merge`, { targetPayeeId });
  const deletePayee = (id: string) => post(`${PAYEES}/${id}/deletion`);
  const deleteCategory = (id: string, targetCategoryId: string | null) =>
    post(`/api/v1/categories/${id}/deletion`, { targetCategoryId });

  const setDefault = (id: string, defaultCategoryId: string | null) =>
    ledger.db.payee.update({ where: { id }, data: { defaultCategoryId } });
  const defaultOf = async (id: string) =>
    (await ledger.db.payee.findUniqueOrThrow({ where: { id } }))
      .defaultCategoryId;
  const transactionsOf = (payeeId: string | null) =>
    ledger.db.transaction.count({ where: { payeeId, kind: 'REGULAR' } });

  /** "ESSELUNGA SPA", with one transaction, to merge into "Esselunga". */
  const situation = async () => {
    const source = await writePayee(ledger, 'ESSELUNGA SPA');
    const target = await writePayee(ledger, 'Esselunga');
    const accountId = await openAccount(ledger, { name: 'Checking' });
    const [transaction] = await writePayeeTransactions(ledger, {
      accountId,
      payeeId: source,
      count: 1,
    });
    return { source, target, accountId, transaction };
  };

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

  describe('a write on the payee that comes before the lock', () => {
    const newTransaction =
      (accountId: string, payeeId: string) => (tx: Prisma.TransactionClient) =>
        tx.transaction.create({
          data: {
            userId,
            accountId,
            payeeId,
            kind: 'REGULAR',
            date: toDbDate('2026-11-06'),
            amount: -4000,
          },
        });

    it('is a transaction: a merge moves it', async () => {
      const { source, target, accountId } = await situation();
      let res: Promise<request.Response> | undefined;
      await holdUncommittedWrite(
        ledger.db,
        newTransaction(accountId, source),
        async () => {
          res = send(merge(source, target));
          expect(await lockWaiters(ledger.db, 1)).toBe(1);
        },
      );
      const done = await settled(res);
      expect(done.status).toBe(200);
      expect(done.body).toMatchObject({ counts: { transactions: 2 } });
      expect(await transactionsOf(target)).toBe(2);
    });

    it('is a transaction: a deletion leaves it without a payee', async () => {
      const { source, accountId } = await situation();
      let res: Promise<request.Response> | undefined;
      await holdUncommittedWrite(
        ledger.db,
        newTransaction(accountId, source),
        async () => {
          res = send(deletePayee(source));
          expect(await lockWaiters(ledger.db, 1)).toBe(1);
        },
      );
      const done = await settled(res);
      expect(done.status).toBe(200);
      expect(done.body).toMatchObject({ counts: { transactions: 2 } });
      expect(await transactionsOf(null)).toBe(2);
    });

    it('is a rule condition and a rule action: a merge moves both', async () => {
      const { source, target } = await situation();
      const coop = await writePayee(ledger, 'Coop');
      const ruleId = await writePayeeRule(ledger, {
        tests: { operator: 'ONE_OF', payeeIds: [coop] },
      });
      let res: Promise<request.Response> | undefined;
      await holdUncommittedWrite(
        ledger.db,
        async (tx) => {
          const condition = await tx.ruleCondition.findFirstOrThrow({
            where: { ruleId },
          });
          await tx.ruleConditionReference.create({
            data: { userId, conditionId: condition.id, payeeId: source },
          });
          await tx.ruleAction.create({
            data: { userId, ruleId, type: 'SET_PAYEE', payeeId: source },
          });
        },
        async () => {
          res = send(merge(source, target));
          expect(await lockWaiters(ledger.db, 1)).toBe(1);
        },
      );
      const done = await settled(res);
      expect(done.status).toBe(200);
      expect(done.body).toMatchObject({
        counts: { rules: 1, ruleConditions: 1, ruleActions: 1 },
      });
      expect(await readRule(ledger.db, ruleId)).toEqual({
        conditions: [
          { operator: 'ONE_OF', payeeIds: [coop, target].toSorted() },
        ],
        actions: [{ type: 'SET_PAYEE', payeeId: target, notes: null }],
      });
    });
  });

  it('refuses a transaction, a condition and an action that come after the lock', async () => {
    const { source, target, accountId, transaction } = await situation();
    const ruleId = await writePayeeRule(ledger, {
      tests: { operator: 'ONE_OF', payeeIds: [target] },
    });
    const { id: conditionId } = await ledger.db.ruleCondition.findFirstOrThrow({
      where: { ruleId },
    });
    let merged: Promise<request.Response> | undefined;
    let created: Promise<request.Response> | undefined;
    const states: Promise<string>[] = [];

    // The merge holds its payees and waits for a transaction the test holds.
    await holdRowLock(ledger.db, 'Transaction', transaction, async () => {
      merged = send(merge(source, target));
      expect(await lockWaiters(ledger.db, 1)).toBe(1);
      created = send(
        post(TRANSACTIONS, {
          accountId,
          date: '2026-11-06',
          amount: -4000,
          payeeId: source,
        }),
      );
      states.push(
        sqlStateOf(
          ledger.db.ruleConditionReference.create({
            data: { userId, conditionId, payeeId: source },
          }),
        ),
        sqlStateOf(
          ledger.db.ruleAction.create({
            data: { userId, ruleId, type: 'SET_PAYEE', payeeId: source },
          }),
        ),
      );
      expect(await lockWaiters(ledger.db, 4)).toBe(4);
    });

    expect((await settled(merged)).status).toBe(200);
    const refused = await settled(created);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: 'DB_FOREIGN_KEY' });
    // 23503: foreign_key_violation.
    expect(await Promise.all(states)).toEqual(['23503', '23503']);
    expect(await transactionsOf(target)).toBe(1);
  });

  describe('against the deletion of a category', () => {
    /** The payee to merge has "Food › Groceries", on it and on a transaction. */
    const withCategory = async () => {
      const ids = await situation();
      const { categoryId } = await createCategory(ledger, 'Food', 'Groceries');
      const other = (await createCategory(ledger, 'Food', 'Other')).categoryId;
      await setDefault(ids.source, categoryId);
      await ledger.db.transaction.update({
        where: { id: ids.transaction },
        data: { categoryId },
      });
      return { ...ids, categoryId, other };
    };

    it.each([['the merge'], ['the deletion']])(
      'finishes both, with %s first',
      async (first) => {
        const { source, target, categoryId, other, transaction } =
          await withCategory();
        const calls = [
          () => send(merge(source, target)),
          () => send(deleteCategory(categoryId, other)),
        ];
        if (first === 'the deletion') calls.reverse();
        const pending: Promise<request.Response>[] = [];

        await holdRowLock(ledger.db, 'Category', categoryId, async () => {
          for (const [i, call] of calls.entries()) {
            pending.push(call());
            expect(await lockWaiters(ledger.db, i + 1)).toBe(i + 1);
          }
        });

        expect((await Promise.all(pending)).map((r) => r.status)).toEqual([
          200, 200,
        ]);
        expect(await defaultOf(target)).toBe(other);
        expect(
          await ledger.db.transaction.findUnique({
            where: { id: transaction },
          }),
        ).toMatchObject({ payeeId: target, categoryId: other });
      },
    );

    it('starts over when the payee takes another default category meanwhile', async () => {
      const { source, target, other } = await withCategory();
      let res: Promise<request.Response> | undefined;
      await holdUncommittedWrite(
        ledger.db,
        (tx) =>
          tx.payee.update({
            where: { id: source },
            data: { defaultCategoryId: other },
          }),
        async () => {
          res = send(merge(source, target));
          expect(await lockWaiters(ledger.db, 1)).toBe(1);
        },
      );
      const done = await settled(res);
      expect(done.status).toBe(200);
      expect(done.body).toMatchObject({ defaultCategoryId: other });
      expect(await defaultOf(target)).toBe(other);
    });

    it('gives up with 503 when the default category changes twice', async () => {
      const { source, target, other } = await withCategory();
      const { categoryId: third } = await createCategory(
        ledger,
        'Food',
        'Third',
      );
      const changing =
        (defaultCategoryId: string) => (tx: Prisma.TransactionClient) =>
          tx.payee.update({
            where: { id: source },
            data: { defaultCategoryId },
          });
      let res: Promise<request.Response> | undefined;
      let second: Promise<void> | undefined;

      // The second change queues behind the merge, takes the payee when the
      // merge starts over, and commits once the merge waits again.
      await holdUncommittedWrite(ledger.db, changing(other), async () => {
        res = send(merge(source, target));
        expect(await lockWaiters(ledger.db, 1)).toBe(1);
        second = holdUncommittedWrite(ledger.db, changing(third), async () => {
          expect(await lockWaiters(ledger.db, 1)).toBe(1);
        });
        expect(await lockWaiters(ledger.db, 2)).toBe(2);
      });
      await second;

      const done = await settled(res);
      expect(done.status).toBe(503);
      expect(done.body).toMatchObject({ error: 'PAYEE_BUSY' });
      expect(await transactionsOf(source)).toBe(1);
      expect(await defaultOf(source)).toBe(third);
    });

    it('answers 503, never 500, to the side the database aborts when a payee changes its default inside a group being deleted', async () => {
      const { source, categoryId, other, transaction } = await withCategory();
      const { groupId } = await ledger.db.category.findUniqueOrThrow({
        where: { id: categoryId },
      });
      let deletion: Promise<request.Response> | undefined;
      let change: Promise<request.Response> | undefined;

      // The deletion of the group holds both categories and waits for the
      // transaction; the change holds the payee and waits for its new
      // category. When the test lets go, the deletion wants the payee.
      await holdRowLock(ledger.db, 'Transaction', transaction, async () => {
        deletion = send(
          post(`/api/v1/category-groups/${groupId}/deletion`, {
            targetCategoryId: null,
          }),
        );
        expect(await lockWaiters(ledger.db, 1)).toBe(1);
        change = send(
          request(ledger.server)
            .patch(`${PAYEES}/${source}`)
            .send({ defaultCategoryId: other }),
        );
        expect(await lockWaiters(ledger.db, 2)).toBe(2);
      });

      const [deleted, changed] = [
        await settled(deletion),
        await settled(change),
      ];
      expect(
        [deleted.status, changed.status].toSorted((x, y) => x - y),
      ).toEqual([200, 503]);
      const [busy, code] =
        changed.status === 503
          ? [changed, 'PAYEE_BUSY']
          : [deleted, 'CATEGORY_BUSY'];
      expect(busy.body).toMatchObject({ statusCode: 503, error: code });
      expect(busy.headers['retry-after']).toBe(
        String(BUSY_RETRY_AFTER_SECONDS),
      );
      expect(await defaultOf(source)).toBe(
        changed.status === 200 ? other : null,
      );
    });
  });

  describe('against writes of transactions', () => {
    it.each([['the merge'], ['the link']])(
      'finishes both a merge and the link of two of its transactions as a transfer, with %s first',
      async (first) => {
        const { source, target, accountId } = await situation();
        const deposit = await openAccount(ledger, { name: 'Deposit' });
        const [low, high] = [testId('one'), testId('two')].toSorted();
        // The higher id is written first: the order of the locks must come
        // from the ids, not from where the rows are in the table.
        for (const row of [
          { id: high, accountId, amount: -2500 },
          { id: low, accountId: deposit, amount: 2500 },
        ]) {
          await ledger.db.transaction.create({
            data: {
              ...row,
              userId,
              payeeId: source,
              kind: 'REGULAR',
              date: toDbDate('2026-11-05'),
            },
          });
        }
        const calls = [
          () => send(merge(source, target)),
          () =>
            send(post(`${TRANSFERS}/links`, { transactionIds: [high, low] })),
        ];
        if (first === 'the link') calls.reverse();
        const pending: Promise<request.Response>[] = [];

        await holdRowLock(ledger.db, 'Transaction', low, async () => {
          for (const [i, call] of calls.entries()) {
            pending.push(call());
            expect(await lockWaiters(ledger.db, i + 1)).toBe(i + 1);
          }
        });

        expect((await Promise.all(pending)).map((r) => r.status)).toEqual([
          200, 200,
        ]);
        expect(await transactionsOf(target)).toBe(1);
        expect(
          await ledger.db.transaction.count({
            where: { kind: 'TRANSFER', payeeId: null },
          }),
        ).toBe(2);
      },
    );

    it('does not move a transaction that takes another payee meanwhile', async () => {
      const { source, target, transaction } = await situation();
      const coop = await writePayee(ledger, 'Coop');
      let res: Promise<request.Response> | undefined;
      await holdUncommittedWrite(
        ledger.db,
        (tx) =>
          tx.transaction.update({
            where: { id: transaction },
            data: { payeeId: coop },
          }),
        async () => {
          res = send(merge(source, target));
          expect(await lockWaiters(ledger.db, 1)).toBe(1);
        },
      );
      const done = await settled(res);
      expect(done.status).toBe(200);
      expect(done.body).toMatchObject({ counts: { transactions: 0 } });
      expect(await transactionsOf(coop)).toBe(1);
    });
  });

  describe('against other writes on the target', () => {
    it('runs two merges into one target, whose payees are in the same condition', async () => {
      const { source, target } = await situation();
      const other = await writePayee(ledger, 'ESSELUNGA SRL');
      const ruleId = await writePayeeRule(ledger, {
        tests: { operator: 'ONE_OF', payeeIds: [source, other] },
        setsPayee: source,
      });
      const { id: actionId } = await ledger.db.ruleAction.findFirstOrThrow({
        where: { ruleId },
      });
      const pending: Promise<request.Response>[] = [];

      // The first merge has moved its value of the condition and waits for the
      // action; the second must not move its own without seeing the first.
      await holdRowLock(ledger.db, 'RuleAction', actionId, async () => {
        pending.push(send(merge(source, target)));
        expect(await lockWaiters(ledger.db, 1)).toBe(1);
        pending.push(send(merge(other, target)));
        expect(await lockWaiters(ledger.db, 2)).toBe(2);
      });

      expect((await Promise.all(pending)).map((r) => r.status)).toEqual([
        200, 200,
      ]);
      expect((await readRule(ledger.db, ruleId)).conditions).toEqual([
        { operator: 'ONE_OF', payeeIds: [target] },
      ]);
    });

    it('answers the default category the target really has', async () => {
      const { source, target } = await situation();
      const { categoryId } = await createCategory(ledger, 'Food', 'Groceries');
      const other = (await createCategory(ledger, 'Food', 'Other')).categoryId;
      await setDefault(source, categoryId);
      let res: Promise<request.Response> | undefined;

      await holdUncommittedWrite(
        ledger.db,
        (tx) =>
          tx.payee.update({
            where: { id: target },
            data: { defaultCategoryId: other },
          }),
        async () => {
          res = send(merge(source, target));
          expect(await lockWaiters(ledger.db, 1)).toBe(1);
        },
      );

      const done = await settled(res);
      expect(done.status).toBe(200);
      expect(await defaultOf(target)).toBe(other);
      expect(done.body).toMatchObject({ defaultCategoryId: other });
    });

    it('leaves it free for a new transaction meanwhile', async () => {
      const { source, target, accountId, transaction } = await situation();
      let res: Promise<request.Response> | undefined;
      await holdRowLock(ledger.db, 'Transaction', transaction, async () => {
        res = send(merge(source, target));
        expect(await lockWaiters(ledger.db, 1)).toBe(1);
        const created = await post(TRANSACTIONS, {
          accountId,
          date: '2026-11-06',
          amount: -4000,
          payeeId: target,
        }).timeout(NO_WAIT_MS);
        expect(created.status).toBe(201);
      });
      expect((await settled(res)).status).toBe(200);
      expect(await transactionsOf(target)).toBe(2);
    });
  });

  it('runs two crossed merges one after the other', async () => {
    const { source, target, accountId } = await situation();
    await writePayeeTransactions(ledger, {
      accountId,
      payeeId: target,
      count: 2,
    });
    // The merge that starts from the lower id is sent first: with locks out of
    // order, the other one would hold the higher id while it waits.
    const [a, b] = [source, target].toSorted();
    const pending: Promise<request.Response>[] = [];

    await holdRowLock(ledger.db, 'Payee', a, async () => {
      pending.push(send(merge(a, b)));
      expect(await lockWaiters(ledger.db, 1)).toBe(1);
      pending.push(send(merge(b, a)));
      expect(await lockWaiters(ledger.db, 2)).toBe(2);
    });

    const statuses = (await Promise.all(pending)).map((r) => r.status);
    expect([
      [200, 404],
      [200, 422],
    ]).toContainEqual(statuses.toSorted((x, y) => x - y));
    const left = await ledger.db.payee.findMany();
    expect(left).toHaveLength(1);
    expect(await transactionsOf(left[0].id)).toBe(3);
  });

  it(
    'waits no longer than the lock timeout, then answers 503 PAYEE_BUSY and writes nothing',
    async () => {
      const { source, target } = await situation();
      const { categoryId } = await createCategory(ledger, 'Food', 'Groceries');
      const before = await ledger.db.payee.findMany({ orderBy: { id: 'asc' } });
      const answers: request.Response[] = [];
      let waited = 0;

      await holdRowLock(
        ledger.db,
        'Payee',
        source,
        () =>
          holdRowLock(
            ledger.db,
            'Category',
            categoryId,
            async () => {
              const started = Date.now();
              const patch = request(ledger.server).patch(`${PAYEES}/${source}`);
              answers.push(
                ...(await Promise.all([
                  send(merge(source, target)),
                  send(deletePayee(source)),
                  send(patch.send({ name: 'Other' })),
                  send(
                    post(PAYEES, {
                      name: 'New',
                      defaultCategoryId: categoryId,
                    }),
                  ),
                ])),
              );
              waited = Date.now() - started;
            },
            ROW_LOCK_TIMEOUT_MS * 4,
          ),
        ROW_LOCK_TIMEOUT_MS * 4,
      );

      expect(waited).toBeGreaterThanOrEqual(ROW_LOCK_TIMEOUT_MS);
      expect(answers).toHaveLength(4);
      for (const res of answers) {
        expect(res.status).toBe(503);
        expect(res.body).toMatchObject({ error: 'PAYEE_BUSY' });
        expect(res.headers['retry-after']).toBe(
          String(BUSY_RETRY_AFTER_SECONDS),
        );
      }
      expect(
        await ledger.db.payee.findMany({ orderBy: { id: 'asc' } }),
      ).toEqual(before);
      expect(await transactionsOf(source)).toBe(1);
    },
    ROW_LOCK_TIMEOUT_MS * 6,
  );
});
