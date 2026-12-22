import { Logger } from '@nestjs/common';
import request from 'supertest';
import { toDbDate } from '../src/common/calendar-date.js';
import {
  BUSY_RETRY_AFTER_SECONDS,
  ROW_LOCK_TIMEOUT_MS,
} from '../src/common/row-lock.js';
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
  send,
  settled,
} from './support/locks.js';
import {
  ACCOUNTS,
  balanceAt,
  createCategory,
  ErrorBody,
  openAccount,
  TransactionBody,
  TRANSACTIONS,
  TransferBody,
  TRANSFERS,
} from './support/transactions.js';

// Every write of a transaction takes the lock of its accounts and reads again
// under it what it decides on (D-139, K-Q3). Each test holds a lock, sees the
// requests wait in pg_stat_activity, then releases it: the requests run in the
// order they queued, one after the other.
describe('Transactions under concurrent writes (E2E)', () => {
  let ledger: LedgerApp;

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

  it('D-65: a transaction against a starting balance moved at the same time is rejected', async () => {
    const fineco = await openAccount(ledger, {
      name: 'Fineco',
      amount: 100000,
      date: '2026-03-01',
    });

    let move: Promise<request.Response> | undefined;
    let create: Promise<request.Response> | undefined;
    await holdRowLock(ledger.db, 'Account', fineco, async () => {
      move = send(
        request(ledger.server)
          .patch(`${ACCOUNTS}/${fineco}/starting-balance`)
          .send({ date: '2026-04-01' }),
      );
      expect(await lockWaiters(ledger.db, 1)).toBe(1);
      create = send(
        request(ledger.server)
          .post(TRANSACTIONS)
          .send({ accountId: fineco, date: '2026-03-15', amount: -5000 }),
      );
      expect(await lockWaiters(ledger.db, 2)).toBe(2);
    });

    expect((await settled(move)).status).toBe(200);
    const res = await settled(create);
    expect(res.status).toBe(422);
    expect((res.body as ErrorBody).error).toBe('DATE_BEFORE_STARTING_BALANCE');
    expect(await ledger.db.transaction.count()).toBe(1);
  });

  it('D-139: moving the date of a transaction and confirming a balance run one after the other', async () => {
    const checking = await openAccount(ledger, {
      name: 'Checking',
      amount: 100000,
      date: '2026-10-01',
    });
    const rent = (
      (
        await request(ledger.server)
          .post(TRANSACTIONS)
          .send({ accountId: checking, date: '2026-10-20', amount: -10000 })
          .expect(201)
      ).body as TransactionBody
    ).id;

    let move: Promise<request.Response> | undefined;
    let confirm: Promise<request.Response> | undefined;
    await holdRowLock(ledger.db, 'Account', checking, async () => {
      move = send(
        request(ledger.server)
          .patch(`${TRANSACTIONS}/${rent}`)
          .send({ date: '2026-11-05' }),
      );
      expect(await lockWaiters(ledger.db, 1)).toBe(1);
      confirm = send(
        request(ledger.server)
          .post(`${ACCOUNTS}/${checking}/balance-adjustments`)
          .send({ balance: 100000, date: '2026-10-31' }),
      );
      expect(await lockWaiters(ledger.db, 2)).toBe(2);
    });

    expect((await settled(move)).status).toBe(200);
    const res = await settled(confirm);
    expect(res.status).toBe(200);
    // The confirmation read the moved date under the lock: no difference.
    expect((res.body as { adjustment: unknown }).adjustment).toBeNull();
    expect(await balanceAt(ledger, checking, '2026-10-31')).toBe(100000);
    expect(await balanceAt(ledger, checking, '2026-11-05')).toBe(90000);
  });

  it('D-139: two transfers in opposite directions between the same accounts both succeed, with no deadlock', async () => {
    const one = await openAccount(ledger, { name: 'One', amount: 100000 });
    const two = await openAccount(ledger, { name: 'Two', amount: 100000 });
    // The bodies are built on the order of the ids, not of the names: the
    // test holds the account with the lower id, and each request names the
    // two accounts in another order.
    const [low, high] = [one, two].sort();
    const send2 = (from: string, to: string, amount: number) =>
      send(
        request(ledger.server).post(TRANSFERS).send({
          fromAccountId: from,
          toAccountId: to,
          amount,
          date: '2026-10-10',
        }),
      );

    let lowToHigh: Promise<request.Response> | undefined;
    let highToLow: Promise<request.Response> | undefined;
    await holdRowLock(ledger.db, 'Account', low, async () => {
      lowToHigh = send2(low, high, 10000);
      expect(await lockWaiters(ledger.db, 1)).toBe(1);
      highToLow = send2(high, low, 5000);
      expect(await lockWaiters(ledger.db, 2)).toBe(2);
    });

    expect((await settled(lowToHigh)).status).toBe(201);
    expect((await settled(highToLow)).status).toBe(201);
    expect(await balanceAt(ledger, low, '2026-10-10')).toBe(95000);
    expect(await balanceAt(ledger, high, '2026-10-10')).toBe(105000);
  });

  it('D-114: a transfer against a starting balance of the other account moved at the same time is rejected', async () => {
    const checking = await openAccount(ledger, {
      name: 'Checking',
      date: '2026-01-01',
    });
    const deposit = await openAccount(ledger, {
      name: 'Deposit',
      amount: 100000,
      date: '2026-02-01',
    });

    let move: Promise<request.Response> | undefined;
    let transfer: Promise<request.Response> | undefined;
    await holdRowLock(ledger.db, 'Account', deposit, async () => {
      move = send(
        request(ledger.server)
          .patch(`${ACCOUNTS}/${deposit}/starting-balance`)
          .send({ date: '2026-06-01' }),
      );
      expect(await lockWaiters(ledger.db, 1)).toBe(1);
      transfer = send(
        request(ledger.server).post(TRANSFERS).send({
          fromAccountId: checking,
          toAccountId: deposit,
          amount: 30000,
          date: '2026-03-01',
        }),
      );
      expect(await lockWaiters(ledger.db, 2)).toBe(2);
    });

    expect((await settled(move)).status).toBe(200);
    const res = await settled(transfer);
    expect(res.status).toBe(422);
    expect((res.body as ErrorBody).error).toBe(
      'COUNTERPART_BEFORE_STARTING_BALANCE',
    );
    expect(await ledger.db.transaction.count()).toBe(2);
  });

  /** A REGULAR transaction written through the API; its id. */
  const regular = async (body: Record<string, unknown>): Promise<string> =>
    (
      (await request(ledger.server).post(TRANSACTIONS).send(body).expect(201))
        .body as TransactionBody
    ).id;

  /** Expects the 503 of a busy lock, with its Retry-After (D-140). */
  const expectBusy = (res: request.Response | undefined) => {
    expect(res?.status).toBe(503);
    expect(res?.headers['retry-after']).toBe(String(BUSY_RETRY_AFTER_SECONDS));
    expect(res?.body).toMatchObject({ statusCode: 503, error: 'ACCOUNT_BUSY' });
  };

  it.each<
    [string, (checking: string, other: string, row: string) => request.Test]
  >([
    [
      'POST /transactions',
      (checking) =>
        request(ledger.server)
          .post(TRANSACTIONS)
          .send({ accountId: checking, date: '2026-10-20', amount: -100 }),
    ],
    [
      'POST /transfers',
      (checking, other) =>
        request(ledger.server).post(TRANSFERS).send({
          fromAccountId: other,
          toAccountId: checking,
          amount: 100,
          date: '2026-10-20',
        }),
    ],
    [
      'DELETE /transactions/:id',
      (_, __, row) => request(ledger.server).delete(`${TRANSACTIONS}/${row}`),
    ],
  ])(
    'D-139: %s waits for the account lock no longer than the lock timeout, then answers 503 and writes nothing',
    async (_, write) => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const other = await openAccount(ledger, { name: 'Deposit' });
      const row = await regular({
        accountId: checking,
        date: '2026-10-05',
        amount: -5000,
      });
      const before = await ledger.db.transaction.findMany({
        orderBy: { id: 'asc' },
      });
      let res: request.Response | undefined;
      let waited = 0;

      await holdRowLock(
        ledger.db,
        'Account',
        checking,
        async () => {
          const started = Date.now();
          res = await send(write(checking, other, row));
          waited = Date.now() - started;
        },
        ROW_LOCK_TIMEOUT_MS * 4,
      );

      expectBusy(res);
      expect(waited).toBeGreaterThanOrEqual(ROW_LOCK_TIMEOUT_MS);
      expect(
        await ledger.db.transaction.findMany({ orderBy: { id: 'asc' } }),
      ).toEqual(before);
    },
    ROW_LOCK_TIMEOUT_MS * 6,
  );

  it(
    'R2: a write that waits past the limit on a category being deleted answers 503 ACCOUNT_BUSY (D-141)',
    async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const { categoryId } = await createCategory(ledger, 'Food', 'Groceries');
      let res: request.Response | undefined;

      // The test holds the category as its deletion does (#92): the new
      // transaction's foreign key waits for it.
      await holdRowLock(
        ledger.db,
        'Category',
        categoryId,
        async () => {
          res = await send(
            request(ledger.server).post(TRANSACTIONS).send({
              accountId: checking,
              date: '2026-10-20',
              amount: -100,
              categoryId,
            }),
          );
        },
        ROW_LOCK_TIMEOUT_MS * 4,
      );

      expectBusy(res);
      expect(
        await ledger.db.transaction.count({ where: { kind: 'REGULAR' } }),
      ).toBe(0);
    },
    ROW_LOCK_TIMEOUT_MS * 6,
  );

  it(
    'R4: a link the database aborts in a deadlock with a category deletion answers 503 ACCOUNT_BUSY (D-141)',
    async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const deposit = await openAccount(ledger, { name: 'Deposit' });
      const { categoryId } = await createCategory(ledger, 'Home', 'Other');
      const ids = [
        await regular({
          accountId: checking,
          date: '2026-10-03',
          amount: -20000,
          categoryId,
        }),
        await regular({
          accountId: deposit,
          date: '2026-10-04',
          amount: 20000,
          categoryId,
        }),
      ];
      const [low, high] = [...ids].sort();
      const before = await ledger.db.transaction.findMany({
        orderBy: { id: 'asc' },
      });
      let link: Promise<request.Response> | undefined;

      // The test does what the deletion of the category does (#92): it holds
      // the category and moves its transactions, here the one the link
      // updates last first. The link updates the rows in order of id, so it
      // takes the lower one and waits for the higher; the test then asks for
      // the lower one, and the cycle closes. The test waits 10 s before it
      // looks for a deadlock, the application 1 s: the database aborts the
      // link, and the test rolls back.
      const rollback = new Error('rollback');
      await expect(
        ledger.db.$transaction(
          async (tx) => {
            await tx.$executeRaw`SET LOCAL deadlock_timeout = '10s'`;
            await tx.$queryRaw`SELECT 1 FROM "Category" WHERE "id" = ${categoryId}::uuid FOR UPDATE`;
            await tx.$executeRaw`UPDATE "Transaction" SET "notes" = 'moved' WHERE "id" = ${high}::uuid`;
            link = send(
              request(ledger.server)
                .post(`${TRANSFERS}/links`)
                .send({ transactionIds: ids }),
            );
            expect(await lockWaiters(ledger.db, 1)).toBe(1);
            await tx.$executeRaw`UPDATE "Transaction" SET "notes" = 'moved' WHERE "id" = ${low}::uuid`;
            throw rollback;
          },
          { timeout: ROW_LOCK_TIMEOUT_MS * 4 },
        ),
      ).rejects.toBe(rollback);

      expectBusy(await settled(link));
      expect(
        await ledger.db.transaction.findMany({ orderBy: { id: 'asc' } }),
      ).toEqual(before);
    },
    ROW_LOCK_TIMEOUT_MS * 6,
  );

  /** Opens Checking and Deposit and records 500.00 from one to the other. */
  const transferPair = async () => {
    const checking = await openAccount(ledger, { name: 'Checking' });
    const deposit = await openAccount(ledger, { name: 'Deposit' });
    const pair = (
      await request(ledger.server)
        .post(TRANSFERS)
        .send({
          fromAccountId: checking,
          toAccountId: deposit,
          amount: 50000,
          date: '2026-10-10',
        })
        .expect(201)
    ).body as { from: TransactionBody; to: TransactionBody };
    return { checking, deposit, ...pair };
  };

  it.each(['from-transaction', 'links'])(
    'D-141: %s keeps the category a deletion moved the transaction to meanwhile',
    async (route) => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const brokerage = await openAccount(ledger, {
        name: 'Brokerage',
        isOnBudget: false,
      });
      const { categoryId: deleted } = await createCategory(
        ledger,
        'Savings',
        'Old',
      );
      const { categoryId: target } = await createCategory(
        ledger,
        'Investing',
        'New',
      );
      const create = async (body: object): Promise<string> =>
        (
          (
            await request(ledger.server)
              .post(TRANSACTIONS)
              .send({ date: '2026-03-01', ...body })
              .expect(201)
          ).body as TransactionBody
        ).id;
      const out = await create({
        accountId: checking,
        amount: -20000,
        categoryId: deleted,
      });
      const into = await create({ accountId: brokerage, amount: 20000 });

      // The writes of a category deletion, in its order: its lock, the
      // transactions moved to the target, the category gone.
      let pending: Promise<request.Response> | undefined;
      await ledger.db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT 1 FROM "Category" WHERE "id" = ${deleted}::uuid FOR UPDATE`;
          await tx.transaction.updateMany({
            where: { categoryId: deleted },
            data: { categoryId: target },
          });
          await tx.category.delete({ where: { id: deleted } });
          pending = send(
            request(ledger.server)
              .post(`${TRANSFERS}/${route}`)
              .send(
                route === 'links'
                  ? { transactionIds: [out, into] }
                  : { transactionId: out, accountId: brokerage },
              ),
          );
          expect(await lockWaiters(ledger.db, 1)).toBe(1);
        },
        { timeout: LOCK_WAIT_TIMEOUT_MS * 2 },
      );

      const res = await settled(pending);
      expect(res.status).toBe(route === 'links' ? 200 : 201);
      expect((res.body as TransferBody).from).toMatchObject({
        id: out,
        kind: 'TRANSFER',
        categoryId: target,
      });
    },
  );

  it("D-139: editing or deleting a side of a transfer waits for the lock of the other side's account", async () => {
    const { deposit, from, to } = await transferPair();

    let edit: Promise<request.Response> | undefined;
    await holdRowLock(ledger.db, 'Account', deposit, async () => {
      edit = send(
        request(ledger.server)
          .patch(`${TRANSACTIONS}/${from.id}`)
          .send({ amount: -45000 }),
      );
      expect(await lockWaiters(ledger.db, 1)).toBe(1);
    });
    expect((await settled(edit)).status).toBe(200);

    let deletion: Promise<request.Response> | undefined;
    await holdRowLock(ledger.db, 'Account', deposit, async () => {
      deletion = send(
        request(ledger.server).delete(`${TRANSACTIONS}/${from.id}`),
      );
      expect(await lockWaiters(ledger.db, 1)).toBe(1);
    });
    expect((await settled(deletion)).status).toBe(204);
    expect(await ledger.db.transaction.count({ where: { id: to.id } })).toBe(0);
  });

  it('D-144: an edit of a transaction that became a side while it waited starts again under the lock of both accounts', async () => {
    const checking = await openAccount(ledger, { name: 'Checking' });
    const deposit = await openAccount(ledger, { name: 'Deposit' });
    const row = await regular({
      accountId: checking,
      date: '2026-10-05',
      amount: -5000,
    });
    let edit: Promise<request.Response> | undefined;

    // The test holds Checking and, meanwhile, links the row to a new side on
    // Deposit, as POST /transfers/links would: the edit locked Checking only,
    // finds two accounts under the lock, and starts again.
    await ledger.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "Account" WHERE "id" = ${checking}::uuid FOR UPDATE`;
      edit = send(
        request(ledger.server)
          .patch(`${TRANSACTIONS}/${row}`)
          .send({ amount: -6000 }),
      );
      expect(await lockWaiters(ledger.db, 1)).toBe(1);
      const side = await tx.transaction.create({
        data: {
          userId: FIXED_USER_ID,
          accountId: deposit,
          kind: 'TRANSFER',
          date: toDbDate('2026-10-05'),
          amount: 5000,
          transferId: row,
        },
      });
      await tx.transaction.update({
        where: { id: row },
        data: { kind: 'TRANSFER', transferId: side.id },
      });
    });

    const res = await settled(edit);
    expect(res.status).toBe(200);
    expect(res.body as TransactionBody).toMatchObject({
      amount: -6000,
      transferAccountId: deposit,
    });
    // The amount is in sync on the side the edit did not know about (D-73).
    expect(
      await ledger.db.transaction.findFirstOrThrow({
        where: { accountId: deposit, kind: 'TRANSFER' },
        select: { amount: true },
      }),
    ).toEqual({ amount: 6000 });
  });

  it('D-144: an edit of a side whose other account is deleted while it waits starts again, on the transaction left', async () => {
    const { checking, deposit, from, to } = await transferPair();
    let edit: Promise<request.Response> | undefined;

    // The test holds Deposit and deletes it as a forced deletion does (#134,
    // balances § Closing and deleting an account): the side on Checking
    // becomes a REGULAR transaction with no transferId.
    await ledger.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "Account" WHERE "id" = ${deposit}::uuid FOR UPDATE`;
      edit = send(
        request(ledger.server)
          .patch(`${TRANSACTIONS}/${from.id}`)
          .send({ notes: 'Rent' }),
      );
      expect(await lockWaiters(ledger.db, 1)).toBe(1);
      await tx.transaction.update({
        where: { id: from.id },
        data: { kind: 'REGULAR', transferId: null },
      });
      await tx.transaction.updateMany({
        where: { accountId: deposit },
        data: { transferId: null },
      });
      await tx.transaction.deleteMany({ where: { accountId: deposit } });
      await tx.account.delete({ where: { id: deposit } });
    });

    const res = await settled(edit);
    expect(res.status).toBe(200);
    expect(res.body as TransactionBody).toMatchObject({
      id: from.id,
      accountId: checking,
      kind: 'REGULAR',
      notes: 'Rent',
      transferId: null,
    });
    expect(await ledger.db.transaction.count({ where: { id: to.id } })).toBe(0);
  });

  // What a write decided on before the lock may be gone once it has it: the
  // transaction deleted on its own, or with its account by a forced deletion
  // (#134). Each test makes the deletion itself, while the request waits.
  describe('a row deleted while the write waits', () => {
    /** Two transactions that can be linked, `out` on Checking and `into` on Deposit. */
    const linkable = async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const deposit = await openAccount(ledger, { name: 'Deposit' });
      const date = '2026-10-05';
      const out = await regular({ accountId: checking, date, amount: -5000 });
      const into = await regular({ accountId: deposit, date, amount: 5000 });
      return { checking, deposit, out, into };
    };
    type Linkable = Awaited<ReturnType<typeof linkable>>;

    const fromTransaction = ({ out, deposit }: Linkable) =>
      request(ledger.server)
        .post(`${TRANSFERS}/from-transaction`)
        .send({ transactionId: out, accountId: deposit });
    const links = ({ out, into }: Linkable) =>
      request(ledger.server)
        .post(`${TRANSFERS}/links`)
        .send({ transactionIds: [out, into] });
    const edit = ({ out }: Linkable) =>
      request(ledger.server)
        .patch(`${TRANSACTIONS}/${out}`)
        .send({ notes: 'Rent' });
    const deletion = ({ out }: Linkable) =>
      request(ledger.server).delete(`${TRANSACTIONS}/${out}`);

    const rows = () =>
      ledger.db.transaction.findMany({ orderBy: { id: 'asc' } });

    it.each<[string, (data: Linkable) => request.Test, number, string, string]>(
      [
        [
          'POST /transfers/from-transaction',
          fromTransaction,
          422,
          'UNKNOWN_TRANSACTION',
          'transactionId: ',
        ],
        [
          'POST /transfers/links',
          links,
          422,
          'UNKNOWN_TRANSACTION',
          'transactionIds.0: ',
        ],
        ['PATCH /transactions/:id', edit, 404, 'TRANSACTION_NOT_FOUND', ''],
        [
          'DELETE /transactions/:id',
          deletion,
          404,
          'TRANSACTION_NOT_FOUND',
          '',
        ],
      ],
    )(
      '%s finds its transaction gone and writes nothing',
      async (_, write, status, error, field) => {
        const data = await linkable();
        const before = await rows();
        let pending: Promise<request.Response> | undefined;

        await ledger.db.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT 1 FROM "Account" WHERE "id" = ${data.checking}::uuid FOR UPDATE`;
          pending = send(write(data));
          expect(await lockWaiters(ledger.db, 1)).toBe(1);
          await tx.transaction.delete({ where: { id: data.out } });
        });

        const res = await settled(pending);
        expect(res.status).toBe(status);
        expect((res.body as ErrorBody).error).toBe(error);
        expect((res.body as ErrorBody).message.startsWith(field)).toBe(true);
        expect(await rows()).toEqual(before.filter((r) => r.id !== data.out));
      },
    );

    it.each<
      [
        string,
        (data: Linkable) => request.Test,
        'checking' | 'deposit',
        number,
        string,
        string,
      ]
    >([
      [
        'POST /transfers/from-transaction, the account of the transaction',
        fromTransaction,
        'checking',
        422,
        'UNKNOWN_TRANSACTION',
        'transactionId: ',
      ],
      [
        'POST /transfers/from-transaction, the other account',
        fromTransaction,
        'deposit',
        422,
        'UNKNOWN_ACCOUNT',
        'accountId: ',
      ],
      [
        'POST /transfers/links, the account of the first transaction',
        links,
        'checking',
        422,
        'UNKNOWN_TRANSACTION',
        'transactionIds.0: ',
      ],
      [
        'POST /transfers/links, the account of the second transaction',
        links,
        'deposit',
        422,
        'UNKNOWN_TRANSACTION',
        'transactionIds.1: ',
      ],
      [
        'PATCH /transactions/:id, its account',
        edit,
        'checking',
        404,
        'TRANSACTION_NOT_FOUND',
        '',
      ],
    ])(
      '%s: finds the account gone and writes nothing',
      async (_, write, which, status, error, field) => {
        const data = await linkable();
        const gone = data[which];
        const before = await rows();
        let pending: Promise<request.Response> | undefined;

        await ledger.db.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT 1 FROM "Account" WHERE "id" = ${gone}::uuid FOR UPDATE`;
          pending = send(write(data));
          expect(await lockWaiters(ledger.db, 1)).toBe(1);
          await tx.transaction.deleteMany({ where: { accountId: gone } });
          await tx.account.delete({ where: { id: gone } });
        });

        const res = await settled(pending);
        expect(res.status).toBe(status);
        expect((res.body as ErrorBody).error).toBe(error);
        expect((res.body as ErrorBody).message.startsWith(field)).toBe(true);
        expect(await rows()).toEqual(
          before.filter((r) => r.accountId !== gone),
        );
      },
    );
  });
});
