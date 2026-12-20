import { Logger } from '@nestjs/common';
import request from 'supertest';
import { toNameKey } from '../src/common/name-key.js';
import { AccountMissingError } from '../src/modules/accounts/accounts.errors.js';
import { AccountsRepository } from '../src/modules/accounts/accounts.repository.js';
import { createCategory, createGroup, createUser } from './support/database.js';
import { writeGoal } from './support/lifecycle.js';
import {
  asUser,
  createLedgerApp,
  FIXED_USER_ID,
  LedgerApp,
  resetWithFixedUser,
  writeTransaction,
} from './support/ledger.js';

const ACCOUNTS = '/api/v1/accounts';

/** How long the lock test lets a query run before it counts as waiting. */
const NO_WAIT_MS = 1000;

// Requests run as the fixed user (D-48). Another user's account answers 404 on
// every route, never 403, and stays as it was; each raw query of the module
// reads only the rows of the user in the context (D-130).
describe('Accounts isolation (E2E)', () => {
  let ledger: LedgerApp;
  let repository: AccountsRepository;
  let otherUser: string;
  let othersAccount: string;

  beforeAll(async () => {
    ledger = await createLedgerApp(new Date('2026-11-09T12:00:00.000Z'));
    repository = ledger.app.get(AccountsRepository);
  });

  beforeEach(async () => {
    await resetWithFixedUser(ledger.db);
    otherUser = await createUser(ledger.db);
    // Another user's "Fineco", opened at 1,000.00 with a later payment.
    const account = await ledger.db.account.create({
      data: {
        userId: otherUser,
        name: 'Fineco',
        nameKey: toNameKey('Fineco'),
        type: 'CHECKING',
        isOnBudget: true,
        currency: 'EUR',
      },
    });
    othersAccount = account.id;
    await ledger.db.transaction.createMany({
      data: [
        {
          userId: otherUser,
          accountId: othersAccount,
          kind: 'STARTING_BALANCE',
          date: new Date('2026-03-01T00:00:00.000Z'),
          amount: 100000,
        },
        {
          userId: otherUser,
          accountId: othersAccount,
          kind: 'REGULAR',
          date: new Date('2026-03-05T00:00:00.000Z'),
          amount: -80000,
        },
      ],
    });
    // Its goal and its rule on the account: a deletion would take them too.
    await writeGoal(
      ledger,
      { name: 'Holidays', accountId: othersAccount },
      otherUser,
    );
    const rule = await ledger.db.rule.create({
      data: { userId: otherUser, position: 1, conditionsOp: 'ALL' },
    });
    await ledger.db.ruleAction.create({
      data: {
        userId: otherUser,
        ruleId: rule.id,
        type: 'TRANSFER_TO',
        accountId: othersAccount,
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

  /** What the other user's account holds, to compare before and after. */
  const othersState = async () => ({
    account: await ledger.db.account.findUniqueOrThrow({
      where: { id: othersAccount },
    }),
    transactions: await ledger.db.transaction.findMany({
      where: { accountId: othersAccount },
      orderBy: { date: 'asc' },
    }),
    goals: await ledger.db.savingsGoal.findMany({
      where: { userId: otherUser },
    }),
    ruleActions: await ledger.db.ruleAction.findMany({
      where: { userId: otherUser },
    }),
  });

  describe("every route with an :id answers 404 to another user's account", () => {
    const routes: [string, () => request.Test][] = [
      [
        'GET /accounts/:id',
        () => request(ledger.server).get(`${ACCOUNTS}/${othersAccount}`),
      ],
      [
        'PATCH /accounts/:id',
        () =>
          request(ledger.server)
            .patch(`${ACCOUNTS}/${othersAccount}`)
            .send({ name: 'Mine now' }),
      ],
      [
        'PATCH /accounts/:id/starting-balance',
        () =>
          request(ledger.server)
            .patch(`${ACCOUNTS}/${othersAccount}/starting-balance`)
            .send({ amount: 0, date: '2026-01-01' }),
      ],
      [
        'GET /accounts/:id/balance',
        () =>
          request(ledger.server)
            .get(`${ACCOUNTS}/${othersAccount}/balance`)
            .query({ date: '2026-03-31' }),
      ],
      [
        'GET /accounts/:id/balance-history',
        () =>
          request(ledger.server).get(
            `${ACCOUNTS}/${othersAccount}/balance-history`,
          ),
      ],
      [
        'POST /accounts/:id/balance-adjustments/preview',
        () =>
          request(ledger.server)
            .post(`${ACCOUNTS}/${othersAccount}/balance-adjustments/preview`)
            .send({ balance: 0, date: '2026-03-31' }),
      ],
      [
        'POST /accounts/:id/balance-adjustments',
        () =>
          request(ledger.server)
            .post(`${ACCOUNTS}/${othersAccount}/balance-adjustments`)
            .send({ balance: 0, date: '2026-03-31' }),
      ],
      [
        'POST /accounts/:id/close',
        () =>
          request(ledger.server)
            .post(`${ACCOUNTS}/${othersAccount}/close`)
            .send({}),
      ],
      [
        'POST /accounts/:id/reopen',
        () =>
          request(ledger.server).post(`${ACCOUNTS}/${othersAccount}/reopen`),
      ],
      [
        'DELETE /accounts/:id',
        () => request(ledger.server).delete(`${ACCOUNTS}/${othersAccount}`),
      ],
      [
        'POST /accounts/:id/forced-deletion/preview',
        () =>
          request(ledger.server).post(
            `${ACCOUNTS}/${othersAccount}/forced-deletion/preview`,
          ),
      ],
      [
        'POST /accounts/:id/forced-deletion',
        () =>
          request(ledger.server).post(
            `${ACCOUNTS}/${othersAccount}/forced-deletion`,
          ),
      ],
    ];

    it.each(routes)('%s', async (_, call) => {
      const before = await othersState();

      const res = await call().expect(404);

      expect(res.body).toMatchObject({
        statusCode: 404,
        error: 'ACCOUNT_NOT_FOUND',
        message: 'Account not found',
      });
      expect(await othersState()).toEqual(before);
    });
  });

  describe("a closure that names another user's account or category (D-143)", () => {
    it.each(['transferAccountId', 'categoryId'] as const)(
      'answers 422 for %s, as an id that does not exist, and writes nothing',
      async (field) => {
        const mine = await request(ledger.server)
          .post(ACCOUNTS)
          .send({
            name: 'Old savings',
            type: 'SAVINGS',
            isOnBudget: true,
            startingBalance: { amount: 30000, date: '2026-03-01' },
          })
          .expect(201);
        const myAccount = (mine.body as { id: string }).id;
        const group = await createGroup(ledger.db, otherUser, 'Savings');
        const othersCategory = await createCategory(
          ledger.db,
          otherUser,
          group,
          'Investments',
        );
        const body =
          field === 'transferAccountId'
            ? { transferAccountId: othersAccount }
            : { categoryId: othersCategory };
        const before = await othersState();

        const res = await request(ledger.server)
          .post(`${ACCOUNTS}/${myAccount}/close`)
          .send(body)
          .expect(422);

        expect(res.body).toMatchObject({
          error:
            field === 'transferAccountId'
              ? 'UNKNOWN_ACCOUNT'
              : 'UNKNOWN_CATEGORY',
        });
        expect((res.body as { message: string }).message).toMatch(
          new RegExp(`^${field}:`),
        );
        expect(await othersState()).toEqual(before);
        const after = await request(ledger.server)
          .get(`${ACCOUNTS}/${myAccount}`)
          .expect(200);
        expect(after.body).toMatchObject({ closedAt: null, balance: 30000 });
      },
    );
  });

  it("lists only the user's accounts, with their own balances", async () => {
    const res = await request(ledger.server).get(ACCOUNTS).expect(200);
    expect(res.body).toEqual([]);

    await request(ledger.server)
      .post(ACCOUNTS)
      .send({
        name: 'Checking',
        type: 'CHECKING',
        isOnBudget: true,
        startingBalance: { amount: 5000, date: '2026-03-01' },
      })
      .expect(201);
    const mine = await request(ledger.server).get(ACCOUNTS).expect(200);
    expect(
      (mine.body as { name: string; balance: number }[]).map((a) => [
        a.name,
        a.balance,
      ]),
    ).toEqual([['Checking', 5000]]);
  });

  it("opens an account with the name of another user's account (D-110)", async () => {
    await request(ledger.server)
      .post(ACCOUNTS)
      .send({
        name: 'fineco',
        type: 'CHECKING',
        isOnBudget: true,
        startingBalance: { amount: 0, date: '2026-03-01' },
      })
      .expect(201);
  });

  describe('raw queries (D-130)', () => {
    it("the history reads only the user's rows", async () => {
      const mine = await request(ledger.server)
        .post(ACCOUNTS)
        .send({
          name: 'Checking',
          type: 'CHECKING',
          isOnBudget: true,
          startingBalance: { amount: 5000, date: '2026-03-01' },
        })
        .expect(201);
      const myAccount = (mine.body as { id: string }).id;
      await writeTransaction(ledger, {
        accountId: myAccount,
        date: '2026-03-05',
        amount: -1000,
      });

      // As the fixed user: their own account, and nothing of the other's.
      expect(
        await asUser(ledger, FIXED_USER_ID, () =>
          repository.history(myAccount, '2026-03-01', '2026-03-31'),
        ),
      ).toEqual([
        { date: '2026-03-01', balance: 5000 },
        { date: '2026-03-05', balance: 4000 },
      ]);
      expect(
        await asUser(ledger, FIXED_USER_ID, () =>
          repository.history(othersAccount, '2026-03-01', '2026-03-31'),
        ),
      ).toEqual([{ date: '2026-03-01', balance: 0 }]);

      // As the other user: their own account only.
      expect(
        await asUser(ledger, otherUser, () =>
          repository.history(othersAccount, '2026-03-01', '2026-03-31'),
        ),
      ).toEqual([
        { date: '2026-03-01', balance: 100000 },
        { date: '2026-03-05', balance: 20000 },
      ]);
      expect(
        await asUser(ledger, otherUser, () =>
          repository.history(myAccount, '2026-03-01', '2026-03-31'),
        ),
      ).toEqual([{ date: '2026-03-01', balance: 0 }]);
    });

    it("the account lock neither finds nor waits for another user's account", async () => {
      // The other user holds the lock on their account; the fixed user asks
      // for it by id and is told it is missing, at once.
      await ledger.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "Account" WHERE "id" = ${othersAccount}::uuid FOR UPDATE`;
        const started = Date.now();
        const attempt = asUser(ledger, FIXED_USER_ID, () =>
          repository.withLockedAccount(othersAccount, () =>
            Promise.resolve('locked'),
          ),
        );
        await expect(attempt).rejects.toBeInstanceOf(AccountMissingError);
        expect(Date.now() - started).toBeLessThan(NO_WAIT_MS);
      });

      // Its owner gets it.
      expect(
        await asUser(ledger, otherUser, () =>
          repository.withLockedAccount(othersAccount, async (account) => [
            account.startingBalance,
            await account.balanceAt('2026-03-31'),
          ]),
        ),
      ).toEqual([{ amount: 100000, date: '2026-03-01' }, 20000]);
    });

    it("locking several accounts, one of another user's makes them all missing", async () => {
      const mine = await request(ledger.server)
        .post(ACCOUNTS)
        .send({
          name: 'Checking',
          type: 'CHECKING',
          isOnBudget: true,
          startingBalance: { amount: 5000, date: '2026-03-01' },
        })
        .expect(201);
      const myAccount = (mine.body as { id: string }).id;
      const work = vi.fn(() => Promise.resolve('locked'));

      await expect(
        asUser(ledger, FIXED_USER_ID, () =>
          repository.withLockedAccounts([myAccount, othersAccount], work),
        ),
      ).rejects.toBeInstanceOf(AccountMissingError);
      expect(work).not.toHaveBeenCalled();

      // Neither account is left locked: both owners lock theirs at once.
      const started = Date.now();
      await asUser(ledger, FIXED_USER_ID, () =>
        repository.withLockedAccount(myAccount, () => Promise.resolve()),
      );
      await asUser(ledger, otherUser, () =>
        repository.withLockedAccount(othersAccount, () => Promise.resolve()),
      );
      expect(Date.now() - started).toBeLessThan(NO_WAIT_MS);
    });
  });
});
