import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import request from 'supertest';
import { toDbDate } from '../src/common/calendar-date.js';
import {
  BUSY_RETRY_AFTER_SECONDS,
  ROW_LOCK_TIMEOUT_MS,
} from '../src/common/row-lock.js';
import {
  holdUncommittedWrite,
  openAccount,
  referencesTo,
  writeTransactions,
} from './support/categories.js';
import {
  createLedgerApp,
  FIXED_USER_ID,
  LedgerApp,
  resetWithFixedUser,
} from './support/ledger.js';
import {
  holdRowLock,
  LOCK_WAIT_TIMEOUT_MS,
  lockWaiters,
  NO_WAIT_MS,
  send,
  settled,
} from './support/locks.js';

const GROUPS = '/api/v1/category-groups';
const CATEGORIES = '/api/v1/categories';

type TransactionClient = Prisma.TransactionClient;

// A confirmed deletion locks the rows it deletes (FOR UPDATE) and its target
// (FOR KEY SHARE), in order of id, before it moves anything: a write that
// points to the category meanwhile is either moved by the deletion or fails
// after it, never lost, and the wait is bounded (categories.md § Concurrent
// writes, D-139's pattern).
describe('Categories under concurrent writes (E2E)', () => {
  let ledger: LedgerApp;

  const group = async (name: string): Promise<string> =>
    (
      (
        await request(ledger.server)
          .post(GROUPS)
          .send({ name, isIncome: false })
          .expect(201)
      ).body as { id: string }
    ).id;

  const category = async (groupId: string, name: string): Promise<string> =>
    (
      (
        await request(ledger.server)
          .post(CATEGORIES)
          .send({ groupId, name })
          .expect(201)
      ).body as { id: string }
    ).id;

  const confirmDeletion = (id: string, targetCategoryId: string | null) =>
    request(ledger.server)
      .post(`${CATEGORIES}/${id}/deletion`)
      .send({ targetCategoryId });

  /** "Food › Restaurants" with one transaction, and "General › Expenses". */
  const situation = async () => {
    const food = await group('Food');
    const general = await group('General');
    const restaurants = await category(food, 'Restaurants');
    const expenses = await category(general, 'Expenses');
    const checking = await openAccount(ledger);
    const [transaction] = await writeTransactions(ledger, {
      accountId: checking,
      categoryId: restaurants,
      count: 1,
    });
    return { food, general, restaurants, expenses, checking, transaction };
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

  it('moves a transaction assigned to the category while it is deleted', async () => {
    const { restaurants, expenses, checking } = await situation();
    let res: Promise<request.Response> | undefined;

    // A transaction on "Restaurants" is written and not yet committed when
    // the deletion starts: the deletion waits for it, then moves it too.
    await holdUncommittedWrite(
      ledger.db,
      (tx) =>
        tx.transaction.create({
          data: {
            userId: FIXED_USER_ID,
            accountId: checking,
            kind: 'REGULAR',
            date: toDbDate('2026-11-06'),
            amount: -4000,
            categoryId: restaurants,
          },
        }),
      async () => {
        res = send(confirmDeletion(restaurants, expenses));
        expect(await lockWaiters(ledger.db, 1)).toBe(1);
      },
    );

    const done = await res;
    expect(done?.status).toBe(200);
    expect(done?.body).toMatchObject({ counts: { transactions: 2 } });
    expect((await referencesTo(ledger.db, restaurants)).transactions).toBe(0);
    expect((await referencesTo(ledger.db, expenses)).transactions).toBe(2);
  });

  it('moves a rule action that sets the category while it is deleted, instead of losing it', async () => {
    const { restaurants, expenses } = await situation();
    let ruleId = '';
    let res: Promise<request.Response> | undefined;

    await holdUncommittedWrite(
      ledger.db,
      async (tx) => {
        const rule = await tx.rule.create({
          data: { userId: FIXED_USER_ID, position: 1, conditionsOp: 'ALL' },
        });
        ruleId = rule.id;
        await tx.ruleAction.create({
          data: {
            userId: FIXED_USER_ID,
            ruleId,
            type: 'SET_CATEGORY',
            categoryId: restaurants,
          },
        });
      },
      async () => {
        res = send(confirmDeletion(restaurants, expenses));
        expect(await lockWaiters(ledger.db, 1)).toBe(1);
      },
    );

    const done = await res;
    expect(done?.status).toBe(200);
    expect(done?.body).toMatchObject({ counts: { ruleActions: 1 } });
    expect(
      await ledger.db.ruleAction.findMany({
        where: { ruleId },
        select: { type: true, categoryId: true },
      }),
    ).toEqual([{ type: 'SET_CATEGORY', categoryId: expenses }]);
  });

  it('runs two crossed deletions one after the other, without a deadlock', async () => {
    const { food, checking } = await situation();
    const a = await category(food, 'Bar');
    const b = await category(food, 'Pizza');
    for (const id of [a, b]) {
      await writeTransactions(ledger, {
        accountId: checking,
        categoryId: id,
        count: 2,
      });
    }
    const [first] = [a, b].sort();
    const pending: Promise<request.Response>[] = [];

    // Both queue on the category with the lower id, which the test holds:
    // A → B locks A then B, B → A locks A then B too, each in its own mode.
    await holdRowLock(ledger.db, 'Category', first, async () => {
      pending.push(send(confirmDeletion(a, b)));
      expect(await lockWaiters(ledger.db, 1)).toBe(1);
      pending.push(send(confirmDeletion(b, a)));
      expect(await lockWaiters(ledger.db, 2)).toBe(2);
    });

    const statuses = (await Promise.all(pending))
      .map((r) => r.status)
      .sort((x, y) => x - y);
    expect([
      [200, 404],
      [200, 422],
    ]).toContainEqual(statuses);
    // One category is left, with the four transactions.
    const left = await ledger.db.category.findMany({
      where: { id: { in: [a, b] } },
      select: { id: true },
    });
    expect(left).toHaveLength(1);
    expect((await referencesTo(ledger.db, left[0].id)).transactions).toBe(4);
  });

  it('leaves the target free for other writes while a deletion holds it', async () => {
    const { restaurants, expenses, checking, transaction } = await situation();
    let res: Promise<request.Response> | undefined;

    // The test holds a transaction of "Restaurants": the deletion has taken
    // its locks and waits for that row. Meanwhile a transaction can still be
    // assigned to "Expenses" and its classification changed: the target is
    // held FOR KEY SHARE, which blocks only its deletion and the change of a
    // key column (its name or its group, in a unique index), not FOR UPDATE.
    await holdRowLock(ledger.db, 'Transaction', transaction, async () => {
      res = send(confirmDeletion(restaurants, expenses));
      expect(await lockWaiters(ledger.db, 1)).toBe(1);
      const started = Date.now();
      await writeTransactions(ledger, {
        accountId: checking,
        categoryId: expenses,
        count: 1,
      });
      const classify = await request(ledger.server)
        .patch(`${CATEGORIES}/${expenses}`)
        .send({ expenseType: 'WANTS' })
        .timeout(NO_WAIT_MS);
      expect(classify.status).toBe(200);
      expect(Date.now() - started).toBeLessThan(NO_WAIT_MS);
    });

    expect((await res)?.status).toBe(200);
    expect((await referencesTo(ledger.db, expenses)).transactions).toBe(2);
    expect(
      await ledger.db.category.findUnique({
        where: { id: expenses },
        select: { expenseType: true },
      }),
    ).toEqual({ expenseType: 'WANTS' });
  });

  it.each([
    ['a category', 'Category' as const, 'restaurants', `${CATEGORIES}`],
    ['a group', 'CategoryGroup' as const, 'food', `${GROUPS}`],
  ])(
    'waits for %s no longer than the lock timeout, then answers 503 CATEGORY_BUSY',
    async (_, table, which, base) => {
      const ids = await situation();
      const id = which === 'food' ? ids.food : ids.restaurants;
      let res: request.Response | undefined;
      let waited = 0;

      await holdRowLock(
        ledger.db,
        table,
        id,
        async () => {
          const started = Date.now();
          res = await send(
            request(ledger.server)
              .post(`${base}/${id}/deletion`)
              .send({ targetCategoryId: null }),
          );
          waited = Date.now() - started;
        },
        ROW_LOCK_TIMEOUT_MS * 4,
      );

      expect(res?.status).toBe(503);
      expect(res?.headers['retry-after']).toBe(
        String(BUSY_RETRY_AFTER_SECONDS),
      );
      expect(res?.body).toMatchObject({
        statusCode: 503,
        error: 'CATEGORY_BUSY',
      });
      expect(waited).toBeGreaterThanOrEqual(ROW_LOCK_TIMEOUT_MS);
      // Nothing was written.
      expect(
        (await referencesTo(ledger.db, ids.restaurants)).transactions,
      ).toBe(1);
    },
    ROW_LOCK_TIMEOUT_MS * 6,
  );

  describe('a move, a rename or a create meanwhile', () => {
    /** Moves a category to another group in a transaction of the test. */
    const moving = (id: string, groupId: string) => (tx: TransactionClient) =>
      tx.category.update({ where: { id }, data: { groupId } });

    it('finds its target when the target moves to another group of its side meanwhile', async () => {
      const { restaurants, expenses } = await situation();
      const bills = await group('Bills');
      let res: Promise<request.Response> | undefined;

      await holdUncommittedWrite(
        ledger.db,
        moving(expenses, bills),
        async () => {
          res = send(confirmDeletion(restaurants, expenses));
          expect(await lockWaiters(ledger.db, 1)).toBe(1);
        },
      );

      const done = await res;
      expect(done?.status).toBe(200);
      expect(done?.body).toMatchObject({
        targetCategoryId: expenses,
        counts: { transactions: 1 },
      });
      expect((await referencesTo(ledger.db, expenses)).transactions).toBe(1);
    });

    it('finds the category when it moves to another group of its side meanwhile', async () => {
      const { restaurants, expenses } = await situation();
      const dining = await group('Dining');
      let res: Promise<request.Response> | undefined;

      await holdUncommittedWrite(
        ledger.db,
        moving(restaurants, dining),
        async () => {
          res = send(confirmDeletion(restaurants, expenses));
          expect(await lockWaiters(ledger.db, 1)).toBe(1);
        },
      );

      const done = await res;
      expect(done?.status).toBe(200);
      expect(
        await ledger.db.category.findUnique({ where: { id: restaurants } }),
      ).toBeNull();
      expect((await referencesTo(ledger.db, expenses)).transactions).toBe(1);
    });

    it.each([
      ['category', 'CATEGORY_NOT_FOUND'],
      ['group', 'CATEGORY_GROUP_NOT_FOUND'],
    ])(
      'answers %s not found to a rename of a row deleted meanwhile',
      async (which, error) => {
        const spareGroup = await group('Spare');
        const spare = await category(spareGroup, 'Spare');
        const [id, path] =
          which === 'category'
            ? [spare, `${CATEGORIES}/${spare}`]
            : [spareGroup, `${GROUPS}/${spareGroup}`];
        let res: Promise<request.Response> | undefined;

        // The row is deleted and not yet committed when the rename reads it:
        // the rename still sees it, waits for its lock, then finds it gone.
        await holdUncommittedWrite(
          ledger.db,
          async (tx) => {
            await tx.category.delete({ where: { id: spare } });
            if (which === 'group') {
              await tx.categoryGroup.delete({ where: { id } });
            }
          },
          async () => {
            res = send(
              request(ledger.server).patch(path).send({ name: 'Renamed' }),
            );
            expect(await lockWaiters(ledger.db, 1)).toBe(1);
          },
        );

        const done = await res;
        expect(done?.status).toBe(404);
        expect(done?.body).toMatchObject({ error });
      },
    );

    it('refuses a category created in a group while the group is deleted, after the deletion', async () => {
      const { food, transaction } = await situation();
      let deletion: Promise<request.Response> | undefined;
      let create: Promise<request.Response> | undefined;

      // The deletion takes its locks, then waits at its first write on a
      // transaction the test holds; a category created in "Food" meanwhile
      // waits for the group's lock.
      await holdRowLock(ledger.db, 'Transaction', transaction, async () => {
        deletion = send(
          request(ledger.server)
            .post(`${GROUPS}/${food}/deletion`)
            .send({ targetCategoryId: null }),
        );
        expect(await lockWaiters(ledger.db, 1)).toBe(1);
        create = send(
          request(ledger.server)
            .post(CATEGORIES)
            .send({ groupId: food, name: 'Bakery' }),
        );
        expect(await lockWaiters(ledger.db, 2)).toBe(2);
      });

      expect((await deletion)?.status).toBe(200);
      const refused = await create;
      expect(refused?.status).toBe(409);
      expect(refused?.body).toMatchObject({ error: 'DB_FOREIGN_KEY' });
      expect(await ledger.db.category.count({ where: { groupId: food } })).toBe(
        0,
      );
    });
  });

  // A preview and a change of a category read the category, then its group,
  // with no lock: another request can delete or move the category in between.
  // The test holds the table of the groups, so that the request stops between
  // the two reads, and commits the other write there.
  describe('a category deleted or moved between two reads of a request', () => {
    const preview = (id: string, targetCategoryId: string | null) =>
      request(ledger.server)
        .post(`${CATEGORIES}/${id}/deletion/preview`)
        .send({ targetCategoryId });

    const change = (id: string, body: object) =>
      request(ledger.server).patch(`${CATEGORIES}/${id}`).send(body);

    /** Commits `write` while no request can read the groups. */
    const withGroupsHeld = (
      write: (tx: TransactionClient) => Promise<unknown>,
    ) =>
      ledger.db.$transaction(
        async (tx) => {
          await tx.$executeRaw`LOCK TABLE "CategoryGroup" IN ACCESS EXCLUSIVE MODE`;
          await write(tx);
        },
        { timeout: LOCK_WAIT_TIMEOUT_MS * 2 },
      );

    /** The response of `call`, with `write` committed between its two reads. */
    const between = async (
      call: request.Test,
      write: (tx: TransactionClient) => Promise<unknown>,
    ) => {
      let pending: Promise<request.Response> | undefined;
      await withGroupsHeld(async (tx) => {
        pending = send(call);
        expect(await lockWaiters(ledger.db, 1)).toBe(1);
        await write(tx);
      });
      return settled(pending);
    };

    /** Deletes a category and its group, as the deletion of the group does. */
    const deleting =
      (id: string, groupId: string) => async (tx: TransactionClient) => {
        await tx.category.delete({ where: { id } });
        await tx.categoryGroup.delete({ where: { id: groupId } });
      };

    /** Moves a category to another group, then deletes the one it was in. */
    const movingOut =
      (id: string, from: string, to: string) =>
      async (tx: TransactionClient) => {
        await tx.category.update({ where: { id }, data: { groupId: to } });
        await tx.categoryGroup.delete({ where: { id: from } });
      };

    it('answers 404 CATEGORY_NOT_FOUND to a preview and to a move of a category deleted with its group', async () => {
      const general = await group('General');
      for (const call of [
        (id: string) => preview(id, null),
        (id: string) => change(id, { groupId: general }),
      ]) {
        const food = await group('Food');
        const restaurants = await category(food, 'Restaurants');

        const res = await between(
          call(restaurants),
          deleting(restaurants, food),
        );

        expect(res.status).toBe(404);
        expect(res.body).toMatchObject({ error: 'CATEGORY_NOT_FOUND' });
      }
    });

    it('answers 422 UNKNOWN_DELETION_TARGET to a preview whose target is deleted with its group', async () => {
      const food = await group('Food');
      const restaurants = await category(food, 'Restaurants');
      const general = await group('General');
      const expenses = await category(general, 'Expenses');
      let pending: Promise<request.Response> | undefined;
      let deletion: Promise<unknown> | undefined;

      // The request stops at the group of the category. The second hold
      // queues behind it, so the request goes on only as far as the group of
      // the target.
      await withGroupsHeld(async () => {
        pending = send(preview(restaurants, expenses));
        expect(await lockWaiters(ledger.db, 1)).toBe(1);
        deletion = withGroupsHeld(async (tx) => {
          expect(await lockWaiters(ledger.db, 1)).toBe(1);
          await deleting(expenses, general)(tx);
        });
        expect(await lockWaiters(ledger.db, 2)).toBe(2);
      });
      await deletion;

      const res = await settled(pending);
      expect(res.status).toBe(422);
      expect(res.body).toMatchObject({ error: 'UNKNOWN_DELETION_TARGET' });
    });

    it('previews and moves a category that left its group, deleted since', async () => {
      const general = await group('General');
      const dining = await group('Dining');
      for (const [name, call] of [
        ['Restaurants', (id: string) => preview(id, null)],
        ['Bars', (id: string) => change(id, { groupId: general })],
      ] as const) {
        const food = await group('Food');
        const moved = await category(food, name);

        const res = await between(call(moved), movingOut(moved, food, dining));

        expect(res.status).toBe(200);
      }
      expect(
        await ledger.db.category.findMany({
          select: { name: true, groupId: true },
          orderBy: { name: 'asc' },
        }),
      ).toEqual([
        { name: 'Bars', groupId: general },
        { name: 'Restaurants', groupId: dining },
      ]);
    });

    it('refuses a 50/30/20 classification on an income category that left its group, deleted since (D-142)', async () => {
      const [work, investments] = await Promise.all(
        ['Work', 'Investments'].map((name) =>
          ledger.db.categoryGroup.create({
            data: {
              userId: FIXED_USER_ID,
              name,
              nameKey: name.toLowerCase(),
              isIncome: true,
            },
          }),
        ),
      );
      const salary = await category(work.id, 'Salary');

      const res = await between(
        change(salary, { expenseType: 'NEEDS' }),
        movingOut(salary, work.id, investments.id),
      );

      expect(res.status).toBe(422);
      expect(res.body).toMatchObject({ error: 'EXPENSE_TYPE_ON_INCOME' });
      expect(
        await ledger.db.category.findUnique({ where: { id: salary } }),
      ).toMatchObject({ groupId: investments.id, expenseType: null });
    });
  });

  it('answers 503 CATEGORY_BUSY, never 500, to the side the database aborts in a deadlock', async () => {
    // The deletion of "Food" with target "Expenses" and a PATCH that moves
    // "Expenses" into "Food" take the same two rows in opposite order: the
    // deletion "Food" then "Expenses", the PATCH "Expenses" (its row) then
    // "Food" (its foreign key). The test holds "Food" so that both queue on
    // it, the deletion first; when it lets go, the deletion takes "Food" and
    // waits for "Expenses", which the PATCH holds while it waits for "Food".
    const { food, restaurants, expenses } = await situation();
    let deletion: Promise<request.Response> | undefined;
    let move: Promise<request.Response> | undefined;

    await holdRowLock(ledger.db, 'CategoryGroup', food, async () => {
      deletion = send(
        request(ledger.server)
          .post(`${GROUPS}/${food}/deletion`)
          .send({ targetCategoryId: expenses }),
      );
      expect(await lockWaiters(ledger.db, 1)).toBe(1);
      move = send(
        request(ledger.server)
          .patch(`${CATEGORIES}/${expenses}`)
          .send({ groupId: food }),
      );
      expect(await lockWaiters(ledger.db, 2)).toBe(2);
    });

    const [deleted, moved] = [await deletion, await move];
    const busy = deleted?.status === 503 ? deleted : moved;
    expect(
      [deleted?.status, moved?.status].sort((x = 0, y = 0) => x - y),
    ).toEqual([200, 503]);
    expect(busy?.body).toMatchObject({
      statusCode: 503,
      error: 'CATEGORY_BUSY',
    });
    expect(busy?.headers['retry-after']).toBe(String(BUSY_RETRY_AFTER_SECONDS));

    const expensesNow = await ledger.db.category.findUnique({
      where: { id: expenses },
      select: { groupId: true },
    });
    if (deleted?.status === 200) {
      // The PATCH was rolled back: "Food" and "Restaurants" are gone, and
      // the transaction moved to "Expenses", still in its own group.
      expect(
        await ledger.db.categoryGroup.findUnique({ where: { id: food } }),
      ).toBeNull();
      expect(expensesNow?.groupId).not.toBe(food);
      expect((await referencesTo(ledger.db, expenses)).transactions).toBe(1);
    } else {
      // The deletion was rolled back: "Expenses" moved into "Food", and
      // "Restaurants" kept its transaction.
      expect(expensesNow?.groupId).toBe(food);
      expect((await referencesTo(ledger.db, restaurants)).transactions).toBe(1);
    }
  });
});
