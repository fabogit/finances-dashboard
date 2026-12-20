import { Logger } from '@nestjs/common';
import request from 'supertest';
import { toDbDate } from '../src/common/calendar-date.js';
import { AccountLock } from '../src/modules/accounts/account-lock.js';
import { AccountMissingError } from '../src/modules/accounts/accounts.errors.js';
import { encodeCursor } from '../src/modules/transactions/search-cursor.js';
import {
  createAccount,
  createCategory as createCategoryRow,
  createGroup,
  createPayee,
  createUser,
} from './support/database.js';
import {
  asUser,
  createLedgerApp,
  FIXED_USER_ID,
  LedgerApp,
  resetWithFixedUser,
} from './support/ledger.js';
import { holdRowLock } from './support/locks.js';
import {
  createCategory,
  ErrorBody,
  MISSING_ID,
  openAccount,
  TRANSACTIONS,
  TransactionBody,
  TRANSFERS,
  writePayee,
} from './support/transactions.js';

/** How long the account lock may take to count as not waiting for another user's row. */
const NO_WAIT_MS = 1000;

// Requests run as the fixed user (D-48). Another user's transaction answers
// 404 on every route with an :id, never 403; another user's account,
// category, payee or transaction in a body answers exactly like one that does
// not exist (D-143); the search never returns, nor positions itself on, a
// row of the other user; nothing of the other user changes. The one raw query
// of the module is the account lock's (AccountLock), tested here too.
describe('Transactions isolation (E2E)', () => {
  let ledger: LedgerApp;
  let other: string;
  let othersAccount: string;
  let othersCategory: string;
  let othersPayee: string;
  let othersRow: string;
  let othersIncome: string;

  /** Everything of the other user that a request could touch. */
  const othersRows = () =>
    ledger.db.transaction.findMany({
      where: { userId: other },
      orderBy: { id: 'asc' },
    });

  /** The transactions of the fixed user. */
  const myRows = () =>
    ledger.db.transaction.findMany({
      where: { userId: { not: other } },
      orderBy: { id: 'asc' },
    });

  const regular = async (body: Record<string, unknown>): Promise<string> =>
    (
      (await request(ledger.server).post(TRANSACTIONS).send(body).expect(201))
        .body as TransactionBody
    ).id;

  /** What a request answers, without what changes from one to the other. */
  const answer = (res: request.Response) => {
    const { error, message, statusCode } = res.body as ErrorBody & {
      statusCode: number;
    };
    return { status: res.status, statusCode, error, message };
  };

  beforeAll(async () => {
    ledger = await createLedgerApp(new Date('2026-11-10T12:00:00.000Z'));
  });

  beforeEach(async () => {
    await resetWithFixedUser(ledger.db);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    // The other user's "Checking" and "Deposit", with a starting balance
    // each, a groceries expense with its category and payee, and an income
    // of the same amount, opposite to the fixed user's −50.00 below.
    other = await createUser(ledger.db);
    othersAccount = await createAccount(ledger.db, other, 'Checking');
    const othersDeposit = await createAccount(ledger.db, other, 'Deposit');
    const group = await createGroup(ledger.db, other, 'Food');
    othersCategory = await createCategoryRow(
      ledger.db,
      other,
      group,
      'Groceries',
    );
    othersPayee = await createPayee(ledger.db, other, 'Market');
    for (const accountId of [othersAccount, othersDeposit]) {
      await ledger.db.transaction.create({
        data: {
          userId: other,
          accountId,
          kind: 'STARTING_BALANCE',
          date: toDbDate('2026-01-01'),
          amount: 100000,
        },
      });
    }
    othersRow = (
      await ledger.db.transaction.create({
        data: {
          userId: other,
          accountId: othersAccount,
          kind: 'REGULAR',
          date: toDbDate('2026-10-05'),
          amount: -5000,
          categoryId: othersCategory,
          payeeId: othersPayee,
          notes: 'Groceries at the market',
        },
      })
    ).id;
    othersIncome = (
      await ledger.db.transaction.create({
        data: {
          userId: other,
          accountId: othersDeposit,
          kind: 'REGULAR',
          date: toDbDate('2026-10-05'),
          amount: 5000,
        },
      })
    ).id;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await ledger.app.close();
    await ledger.db.$disconnect();
  });

  it("answers 404 to GET, PATCH and DELETE of another user's transaction, and changes nothing of theirs", async () => {
    const before = await othersRows();

    for (const test of [
      request(ledger.server).get(`${TRANSACTIONS}/${othersRow}`),
      request(ledger.server)
        .patch(`${TRANSACTIONS}/${othersRow}`)
        .send({ amount: -1 }),
      request(ledger.server).delete(`${TRANSACTIONS}/${othersRow}`),
    ]) {
      const res = await test.expect(404);
      expect((res.body as ErrorBody).error).toBe('TRANSACTION_NOT_FOUND');
    }
    expect(await othersRows()).toEqual(before);
  });

  it("answers another user's reference in a body exactly like one that does not exist, and writes nothing (D-143)", async () => {
    const checking = await openAccount(ledger, { name: 'Checking' });
    const deposit = await openAccount(ledger, { name: 'Deposit' });
    const { categoryId } = await createCategory(ledger, 'Food', 'Groceries');
    const payee = await writePayee(ledger, 'Market');
    const mine = await regular({
      accountId: checking,
      date: '2026-10-05',
      amount: -5000,
      categoryId,
      payeeId: payee,
    });
    const othersBefore = await othersRows();
    const myBefore = await myRows();

    // Each request, with the other user's id, then with an id nobody has.
    const cases: [string, (id: string) => request.Test][] = [
      [
        othersAccount,
        (id) =>
          request(ledger.server)
            .post(TRANSACTIONS)
            .send({ accountId: id, date: '2026-10-06', amount: -100 }),
      ],
      [
        othersCategory,
        (id) =>
          request(ledger.server).post(TRANSACTIONS).send({
            accountId: checking,
            date: '2026-10-06',
            amount: -100,
            categoryId: id,
          }),
      ],
      [
        othersPayee,
        (id) =>
          request(ledger.server).post(TRANSACTIONS).send({
            accountId: checking,
            date: '2026-10-06',
            amount: -100,
            payeeId: id,
          }),
      ],
      [
        othersCategory,
        (id) =>
          request(ledger.server)
            .patch(`${TRANSACTIONS}/${mine}`)
            .send({ categoryId: id }),
      ],
      [
        othersPayee,
        (id) =>
          request(ledger.server)
            .patch(`${TRANSACTIONS}/${mine}`)
            .send({ payeeId: id }),
      ],
      [
        othersAccount,
        (id) =>
          request(ledger.server).post(TRANSFERS).send({
            fromAccountId: checking,
            toAccountId: id,
            amount: 100,
            date: '2026-10-06',
          }),
      ],
      [
        othersAccount,
        (id) =>
          request(ledger.server).post(TRANSFERS).send({
            fromAccountId: id,
            toAccountId: checking,
            amount: 100,
            date: '2026-10-06',
          }),
      ],
      [
        othersRow,
        (id) =>
          request(ledger.server)
            .post(`${TRANSFERS}/from-transaction`)
            .send({ transactionId: id, accountId: deposit }),
      ],
      [
        othersAccount,
        (id) =>
          request(ledger.server)
            .post(`${TRANSFERS}/from-transaction`)
            .send({ transactionId: mine, accountId: id }),
      ],
      [
        othersIncome,
        (id) =>
          request(ledger.server)
            .post(`${TRANSFERS}/links`)
            .send({ transactionIds: [mine, id] }),
      ],
    ];
    for (const [others, send] of cases) {
      const res = await send(others);
      expect(res.status).toBe(422);
      expect(answer(res)).toEqual(answer(await send(MISSING_ID)));
    }

    expect(await othersRows()).toEqual(othersBefore);
    expect(await myRows()).toEqual(myBefore);
  });

  it("never returns another user's rows from the search, whatever the filters or the cursor", async () => {
    const checking = await openAccount(ledger, {
      name: 'Checking',
      amount: 100000,
      date: '2026-09-01',
    });
    const older = await regular({
      accountId: checking,
      date: '2026-10-01',
      amount: -5000,
      notes: 'Groceries at the market',
    });
    const newer = await regular({
      accountId: checking,
      date: '2026-10-10',
      amount: -5000,
      notes: 'Groceries at the market',
    });
    const search = async (body: Record<string, unknown>) =>
      (
        (
          await request(ledger.server)
            .post(`${TRANSACTIONS}/search`)
            .send(body)
            .expect(200)
        ).body as { items: TransactionBody[] }
      ).items.map((row) => row.id);

    expect((await search({})).sort()).toEqual(
      (await myRows()).map((row) => row.id).sort(),
    );
    expect(await search({ text: 'market' })).toEqual([newer, older]);
    expect(await search({ accountIds: [othersAccount] })).toEqual([]);
    expect(await search({ categoryIds: [othersCategory] })).toEqual([]);
    expect(await search({ payeeIds: [othersPayee] })).toEqual([]);

    // A cursor made from the other user's row, dated between the two: the
    // page goes on from there inside the fixed user's rows.
    const row = await ledger.db.transaction.findUniqueOrThrow({
      where: { id: othersRow },
    });
    const cursor = encodeCursor({
      date: '2026-10-05',
      createdAt: row.createdAt,
      id: row.id,
    });
    expect(await search({ text: 'market', cursor })).toEqual([older]);
  });

  it('the account lock finds no account of another user, and does not wait for its row', async () => {
    const lock = ledger.app.get(AccountLock);
    const mine = await openAccount(ledger, { name: 'Checking' });
    let failure: unknown;
    let elapsed = 0;

    await holdRowLock(ledger.db, 'Account', othersAccount, async () => {
      const started = Date.now();
      failure = await asUser(ledger, FIXED_USER_ID, () =>
        lock.run([mine, othersAccount], () => Promise.resolve()),
      ).catch((error: unknown) => error);
      elapsed = Date.now() - started;
    });

    expect(failure).toBeInstanceOf(AccountMissingError);
    expect((failure as AccountMissingError).ids).toEqual([othersAccount]);
    expect(elapsed).toBeLessThan(NO_WAIT_MS);
  });
});
