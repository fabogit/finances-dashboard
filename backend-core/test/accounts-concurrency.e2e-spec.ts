import { Logger } from '@nestjs/common';
import request from 'supertest';
import { toDbDate } from '../src/common/calendar-date.js';
import {
  BUSY_RETRY_AFTER_SECONDS,
  ROW_LOCK_TIMEOUT_MS,
} from '../src/common/row-lock.js';
import {
  asUser,
  createLedgerApp,
  FIXED_USER_ID,
  LedgerApp,
  resetWithFixedUser,
  writeTransaction,
} from './support/ledger.js';
import { AccountsRepository } from '../src/modules/accounts/accounts.repository.js';
import {
  holdRowLock,
  LOCK_WAIT_TIMEOUT_MS,
  lockWaiters,
} from './support/locks.js';

const ACCOUNTS = '/api/v1/accounts';

/** Sends a request now and answers its response when it comes. */
const send = (test: request.Test): Promise<request.Response> =>
  new Promise((resolve, reject) => {
    test.then(resolve, reject);
  });

// No balance is stored, so concurrent changes cannot race on one (BAL-7,
// ADR-0003); a write that reads the balance before writing takes the account
// lock, so two of them run one after the other.
describe('Accounts under concurrent writes (E2E)', () => {
  let ledger: LedgerApp;

  const balanceAt = async (id: string, date: string): Promise<number> => {
    const res = await request(ledger.server)
      .get(`${ACCOUNTS}/${id}/balance`)
      .query({ date })
      .expect(200);
    return (res.body as { balance: number }).balance;
  };

  const openAccount = async (
    amount: number,
    date: string,
    name = 'Fineco',
  ): Promise<string> => {
    const res = await request(ledger.server)
      .post(ACCOUNTS)
      .send({
        name,
        type: 'CHECKING',
        isOnBudget: true,
        startingBalance: { amount, date },
      })
      .expect(201);
    return (res.body as { id: string }).id;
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

  it('BAL-7: edits and deletions need no recalculation', async () => {
    // "Fineco" as at the end of BAL-1.
    const fineco = await openAccount(100000, '2026-03-01');
    const rent = await writeTransaction(ledger, {
      accountId: fineco,
      date: '2026-03-05',
      amount: -80000,
    });
    const salary = await writeTransaction(ledger, {
      accountId: fineco,
      date: '2026-03-27',
      amount: 200000,
    });
    expect(await balanceAt(fineco, '2026-03-31')).toBe(220000);

    // At the same moment: the rent deleted, the salary changed, and balances
    // read. The writes are #74's; here they go through the scoped client,
    // without the account lock. With no stored balance there is nothing for
    // them to race on, so this pins the criterion of the example rather than
    // guarding a lock: #74 tests its writes under the lock (D-139).
    await Promise.all([
      asUser(ledger, FIXED_USER_ID, (prisma) =>
        prisma.transaction.delete({ where: { id: rent } }),
      ),
      asUser(ledger, FIXED_USER_ID, (prisma) =>
        prisma.transaction.update({
          where: { id: salary },
          data: { amount: 210000 },
        }),
      ),
      balanceAt(fineco, '2026-03-31'),
      balanceAt(fineco, '2026-03-04'),
    ]);

    expect(await balanceAt(fineco, '2026-03-31')).toBe(310000);
    expect(await balanceAt(fineco, '2026-03-04')).toBe(100000);
  });

  it('BAL-7: two confirmations of the same balance at the same time write one adjustment', async () => {
    // BAL-3: a derived balance of 1,234.50 at 2026-10-31, set to 1,230.00.
    const checking = await openAccount(123450, '2026-10-01');
    const body = { balance: 123000, date: '2026-10-31' };
    const url = `${ACCOUNTS}/${checking}/balance-adjustments`;
    const pending: Promise<request.Response>[] = [];

    await holdRowLock(ledger.db, 'Account', checking, async () => {
      pending.push(send(request(ledger.server).post(url).send(body)));
      pending.push(send(request(ledger.server).post(url).send(body)));
      // Both wait, and neither has written. Without the account lock they
      // would wait too, on the lock the foreign key of their INSERT takes on
      // the account row, but only after both had read the same balance: then
      // both would write -4.50, which the assertions below catch.
      expect(await lockWaiters(ledger.db, 2)).toBe(2);
      expect(
        await ledger.db.transaction.count({ where: { kind: 'ADJUSTMENT' } }),
      ).toBe(0);
    });
    const answers = await Promise.all(pending);

    expect(answers.map((res) => res.status)).toEqual([200, 200]);
    // The second reads the adjustment of the first: no difference left.
    expect(
      answers
        .map((res) => (res.body as { difference: number }).difference)
        .sort((a, b) => a - b),
    ).toEqual([-450, 0]);
    const adjustments = await ledger.db.transaction.findMany({
      where: { accountId: checking, kind: 'ADJUSTMENT' },
    });
    expect(adjustments).toHaveLength(1);
    expect(adjustments[0]).toMatchObject({
      amount: -450,
      date: toDbDate('2026-10-31'),
    });
    expect(await balanceAt(checking, '2026-10-31')).toBe(123000);
  });

  // The reads of an account and of its balance are one snapshot: an account
  // deleted between them is answered as it was, never with a balance of 0.
  it.each<[string, (id: string) => request.Test, (body: never) => unknown]>([
    [
      'GET /accounts',
      () => request(ledger.server).get(ACCOUNTS),
      (body: { balance: number }[]) => body.map((account) => account.balance),
    ],
    [
      'GET /accounts/:id',
      (id) => request(ledger.server).get(`${ACCOUNTS}/${id}`),
      (body: { balance: number }) => [body.balance],
    ],
    [
      'GET /accounts/:id/balance',
      (id) => request(ledger.server).get(`${ACCOUNTS}/${id}/balance`),
      (body: { balance: number }) => [body.balance],
    ],
    [
      'POST /accounts/:id/balance-adjustments/preview',
      (id) =>
        request(ledger.server)
          .post(`${ACCOUNTS}/${id}/balance-adjustments/preview`)
          .send({ balance: 0 }),
      (body: { derivedBalance: number }) => [body.derivedBalance],
    ],
  ])(
    '%s: an account deleted while it is read keeps its balance',
    async (_, call, balances) => {
      const id = await openAccount(100000, '2026-10-01');

      let pending: Promise<request.Response> | undefined;
      await ledger.db.$transaction(
        async (tx) => {
          await tx.$executeRaw`LOCK TABLE "Transaction" IN ACCESS EXCLUSIVE MODE`;
          pending = send(call(id));
          expect(await lockWaiters(ledger.db, 1)).toBe(1);
          await tx.transaction.deleteMany({ where: { accountId: id } });
          await tx.account.delete({ where: { id } });
        },
        { timeout: LOCK_WAIT_TIMEOUT_MS * 2 },
      );

      const res = await pending!;
      expect(res.status).toBe(200);
      expect(balances(res.body as never)).toEqual([100000]);
    },
  );

  it('an account deleted between two reads of a request answers 404 ACCOUNT_NOT_FOUND', async () => {
    const id = await openAccount(100000, '2026-10-01');

    let pending: Promise<request.Response> | undefined;
    await ledger.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`LOCK TABLE "Transaction" IN ACCESS EXCLUSIVE MODE`;
        pending = send(
          request(ledger.server).get(`${ACCOUNTS}/${id}/balance-history`),
        );
        expect(await lockWaiters(ledger.db, 1)).toBe(1);
        await tx.transaction.deleteMany({ where: { accountId: id } });
        await tx.account.delete({ where: { id } });
      },
      { timeout: LOCK_WAIT_TIMEOUT_MS * 2 },
    );

    const res = await pending!;
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ error: 'ACCOUNT_NOT_FOUND' });
  });

  it('D-65: moving the starting balance waits for the account lock', async () => {
    const fineco = await openAccount(100000, '2026-03-01');
    const pending: Promise<request.Response>[] = [];

    await holdRowLock(ledger.db, 'Account', fineco, async () => {
      pending.push(
        send(
          request(ledger.server)
            .patch(`${ACCOUNTS}/${fineco}/starting-balance`)
            .send({ date: '2026-02-01' }),
        ),
      );
      expect(await lockWaiters(ledger.db, 1)).toBe(1);
      const start = await ledger.db.transaction.findFirstOrThrow({
        where: { accountId: fineco, kind: 'STARTING_BALANCE' },
      });
      expect(start.date).toEqual(toDbDate('2026-03-01'));
    });

    const [moved] = await Promise.all(pending);
    expect(moved.status).toBe(200);
    const start = await ledger.db.transaction.findFirstOrThrow({
      where: { accountId: fineco, kind: 'STARTING_BALANCE' },
    });
    expect(start.date).toEqual(toDbDate('2026-02-01'));
  });

  // The race of balances.md § Concurrent writes: a starting balance moved
  // later while an adjustment is written between its old and its new date.
  // Whichever takes the lock first wins, and the other is refused, so no
  // transaction ends up before the starting balance (D-65).
  it.each([
    ['the move first', 'move', 200, 422, 'DATE_BEFORE_STARTING_BALANCE', 0],
    [
      'the confirmation first',
      'confirm',
      422,
      200,
      'STARTING_BALANCE_AFTER_TRANSACTION',
      1,
    ],
  ] as const)(
    'D-65: moving the starting balance later and confirming a balance before its new date, %s',
    async (_, first, moveStatus, confirmStatus, refused, adjustmentsLeft) => {
      const checking = await openAccount(123450, '2026-10-01');
      const move = () =>
        send(
          request(ledger.server)
            .patch(`${ACCOUNTS}/${checking}/starting-balance`)
            .send({ date: '2026-10-15' }),
        );
      const confirm = () =>
        send(
          request(ledger.server)
            .post(`${ACCOUNTS}/${checking}/balance-adjustments`)
            .send({ balance: 123000, date: '2026-10-10' }),
        );
      const order = first === 'move' ? [move, confirm] : [confirm, move];
      const pending: Promise<request.Response>[] = [];

      // Queued on the lock in this order: PostgreSQL grants it in turn.
      await holdRowLock(ledger.db, 'Account', checking, async () => {
        pending.push(order[0]());
        expect(await lockWaiters(ledger.db, 1)).toBe(1);
        pending.push(order[1]());
        expect(await lockWaiters(ledger.db, 2)).toBe(2);
      });
      const answers = await Promise.all(pending);
      const [moved, confirmed] =
        first === 'move' ? answers : [answers[1], answers[0]];

      expect(moved.status).toBe(moveStatus);
      expect(confirmed.status).toBe(confirmStatus);
      expect(
        [moved, confirmed].map((r) => (r.body as { error?: string }).error),
      ).toContain(refused);
      expect(
        await ledger.db.transaction.count({
          where: { accountId: checking, kind: 'ADJUSTMENT' },
        }),
      ).toBe(adjustmentsLeft);
    },
  );

  it('D-139: two writes that lock the same accounts in opposite orders do not deadlock', async () => {
    const repository = ledger.app.get(AccountsRepository);
    const fineco = await openAccount(100000, '2026-03-01');
    const savings = await openAccount(50000, '2026-03-01', 'Savings');
    // A write that changes both accounts, as a transfer of #74 will: each
    // adds an adjustment to the two accounts it names, in its own order.
    const write = (ids: string[]) =>
      asUser(ledger, FIXED_USER_ID, () =>
        repository.withLockedAccounts(ids, async (accounts) => {
          for (const account of accounts) {
            await account.addAdjustment(-100, '2026-03-02');
          }
          return accounts.map((account) => account.id);
        }),
      );
    const pending: Promise<string[]>[] = [];

    // Both queue while the test holds Fineco: the first asks for Fineco then
    // Savings, the second for Savings then Fineco. Locking in the order given,
    // the second would take Savings and the two would wait for each other.
    await holdRowLock(ledger.db, 'Account', fineco, async () => {
      pending.push(write([fineco, savings]));
      expect(await lockWaiters(ledger.db, 1)).toBe(1);
      pending.push(write([savings, fineco]));
      expect(await lockWaiters(ledger.db, 2)).toBe(2);
    });

    // Both commit, and each answers its accounts in the order it gave.
    expect(await Promise.all(pending)).toEqual([
      [fineco, savings],
      [savings, fineco],
    ]);
    expect(await balanceAt(fineco, '2026-03-31')).toBe(99800);
    expect(await balanceAt(savings, '2026-03-31')).toBe(49800);
  });

  it.each([
    [
      'confirming a balance',
      (id: string) =>
        request(ledger.server)
          .post(`${ACCOUNTS}/${id}/balance-adjustments`)
          .send({ balance: 123000, date: '2026-10-31' }),
    ],
    [
      'moving the starting balance',
      (id: string) =>
        request(ledger.server)
          .patch(`${ACCOUNTS}/${id}/starting-balance`)
          .send({ date: '2026-09-01' }),
    ],
  ])(
    'D-139: %s waits for the account lock no longer than the lock timeout, then answers 503',
    async (_, write) => {
      const checking = await openAccount(123450, '2026-10-01');
      let res: request.Response | undefined;
      let waited = 0;

      // The test holds the lock past the limit, and gets the answer while it
      // still holds it.
      await holdRowLock(
        ledger.db,
        'Account',
        checking,
        async () => {
          const started = Date.now();
          res = await send(write(checking));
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
        error: 'ACCOUNT_BUSY',
      });
      expect(waited).toBeGreaterThanOrEqual(ROW_LOCK_TIMEOUT_MS);
      // Nothing was written: no adjustment, the starting balance where it was.
      expect(
        await ledger.db.transaction.findMany({
          where: { accountId: checking },
          select: { kind: true, date: true },
        }),
      ).toEqual([{ kind: 'STARTING_BALANCE', date: toDbDate('2026-10-01') }]);
    },
    ROW_LOCK_TIMEOUT_MS * 6,
  );
});
