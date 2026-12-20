import { Logger } from '@nestjs/common';
import request from 'supertest';
import {
  createLedgerApp,
  LedgerApp,
  resetWithFixedUser,
} from './support/ledger.js';
import {
  ACCOUNTS,
  balanceAt,
  createCategory,
  ErrorBody,
  MISSING_ID,
  netWorth,
  openAccount,
  TRANSFERS,
  TransferBody,
} from './support/transactions.js';

// The examples of the transfers flow (documents/flows/transfers.md) and the
// transfer of BAL-8, on the real application. Spending, income and Net Worth
// totals are the analytics of #95: here the tests check what they read, the
// kind and where the category is (TRF-1, TRF-2, TRF-6, TRF-7).
describe('Transfers (E2E)', () => {
  let ledger: LedgerApp;

  const transfer = (body: Record<string, unknown>) =>
    request(ledger.server).post(TRANSFERS).send(body);

  /** Records a transfer by hand and answers its two sides. */
  const transferred = async (
    body: Record<string, unknown>,
  ): Promise<TransferBody> =>
    (await transfer(body).expect(201)).body as TransferBody;

  beforeAll(async () => {
    ledger = await createLedgerApp(new Date('2026-11-09T12:00:00.000Z'));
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

  describe('by hand (POST /transfers)', () => {
    it('TRF-1: a transfer between two on-budget accounts', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const deposit = await openAccount(ledger, {
        name: 'Deposit',
        type: 'SAVINGS',
      });

      const { from, to } = await transferred({
        fromAccountId: checking,
        toAccountId: deposit,
        amount: 50000,
        date: '2026-10-10',
      });

      expect(from).toMatchObject({
        accountId: checking,
        kind: 'TRANSFER',
        amount: -50000,
        date: '2026-10-10',
        transferId: to.id,
        transferAccountId: deposit,
        categoryId: null,
        payeeId: null,
      });
      expect(to).toMatchObject({
        accountId: deposit,
        kind: 'TRANSFER',
        amount: 50000,
        date: '2026-10-10',
        transferId: from.id,
        transferAccountId: checking,
        categoryId: null,
        payeeId: null,
      });
      // October's spending and income do not include them: the analytics
      // (#95) count a TRANSFER only with a category, which neither side has.
      const rows = await ledger.db.transaction.findMany({
        where: { kind: 'TRANSFER' },
      });
      expect(rows).toHaveLength(2);
    });

    it('TRF-2: a transfer to an off-budget account has the category on the on-budget side', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const brokerage = await openAccount(ledger, {
        name: 'Brokerage',
        isOnBudget: false,
        type: 'INVESTMENT',
      });
      const { categoryId } = await createCategory(
        ledger,
        'Savings',
        'Investments',
      );

      const { from, to } = await transferred({
        fromAccountId: checking,
        toAccountId: brokerage,
        amount: 30000,
        date: '2026-10-15',
        categoryId,
      });

      expect(from).toMatchObject({ amount: -30000, categoryId });
      expect(to).toMatchObject({ amount: 30000, categoryId: null });
    });

    it('TRF-6: a transfer from an off-budget account has the category on the on-budget side', async () => {
      const brokerage = await openAccount(ledger, {
        name: 'Brokerage',
        isOnBudget: false,
        type: 'INVESTMENT',
      });
      const checking = await openAccount(ledger, { name: 'Checking' });
      const { categoryId } = await createCategory(
        ledger,
        'Income',
        'Investment income',
        true,
      );

      const { from, to } = await transferred({
        fromAccountId: brokerage,
        toAccountId: checking,
        amount: 100000,
        date: '2026-10-20',
        categoryId,
      });

      expect(to).toMatchObject({
        accountId: checking,
        amount: 100000,
        categoryId,
      });
      expect(from).toMatchObject({ amount: -100000, categoryId: null });
    });

    it('TRF-7: a transfer between two off-budget accounts', async () => {
      const brokerage = await openAccount(ledger, {
        name: 'Brokerage',
        isOnBudget: false,
        type: 'INVESTMENT',
        amount: 500000,
      });
      const pension = await openAccount(ledger, {
        name: 'Pension fund',
        isOnBudget: false,
        type: 'INVESTMENT',
      });
      const { categoryId } = await createCategory(ledger, 'Savings', 'Pension');
      const before = await netWorth(ledger);

      const { from, to } = await transferred({
        fromAccountId: brokerage,
        toAccountId: pension,
        amount: 200000,
        date: '2026-10-20',
      });

      expect(from.categoryId).toBeNull();
      expect(to.categoryId).toBeNull();
      expect(await netWorth(ledger)).toBe(before);
      const refused = await transfer({
        fromAccountId: brokerage,
        toAccountId: pension,
        amount: 200000,
        date: '2026-10-20',
        categoryId,
      }).expect(422);
      expect((refused.body as ErrorBody).error).toBe('CATEGORY_NOT_ALLOWED');
    });

    it('a category on a transfer between two on-budget accounts is refused (D-28)', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const deposit = await openAccount(ledger, { name: 'Deposit' });
      const { categoryId } = await createCategory(ledger, 'Savings', 'Deposit');

      const res = await transfer({
        fromAccountId: checking,
        toAccountId: deposit,
        amount: 100,
        date: '2026-10-20',
        categoryId,
      }).expect(422);

      expect((res.body as ErrorBody).error).toBe('CATEGORY_NOT_ALLOWED');
      expect(
        await ledger.db.transaction.count({ where: { kind: 'TRANSFER' } }),
      ).toBe(0);
    });

    it('TRF-8: a transfer to the same account is rejected', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });

      const res = await transfer({
        fromAccountId: checking,
        toAccountId: checking,
        amount: 100,
        date: '2026-10-20',
      }).expect(422);

      expect((res.body as ErrorBody).error).toBe('TRANSFER_SAME_ACCOUNT');
      expect(await ledger.db.transaction.count()).toBe(1);
    });

    it("TRF-11: a counterpart before the other account's starting balance", async () => {
      const checking = await openAccount(ledger, {
        name: 'Checking',
        date: '2026-01-01',
      });
      const deposit = await openAccount(ledger, {
        name: 'Deposit',
        amount: 100000,
        date: '2026-06-01',
      });
      const body = {
        fromAccountId: checking,
        toAccountId: deposit,
        amount: 30000,
        date: '2026-03-01',
      };

      const res = await transfer(body).expect(422);

      expect((res.body as ErrorBody).error).toBe(
        'COUNTERPART_BEFORE_STARTING_BALANCE',
      );
      expect((res.body as ErrorBody).message).toContain('Deposit');
      expect((res.body as ErrorBody).message).toContain('2026-06-01');
      expect(await ledger.db.transaction.count()).toBe(2);

      await request(ledger.server)
        .patch(`${ACCOUNTS}/${deposit}/starting-balance`)
        .send({ date: '2026-02-01' })
        .expect(200);
      const { from, to } = await transferred(body);
      expect(from.date).toBe('2026-03-01');
      expect(to.date).toBe('2026-03-01');
    });

    it('a source dated before its own starting balance is rejected (D-65)', async () => {
      const checking = await openAccount(ledger, {
        name: 'Checking',
        date: '2026-06-01',
      });
      const deposit = await openAccount(ledger, {
        name: 'Deposit',
        date: '2026-01-01',
      });

      const res = await transfer({
        fromAccountId: checking,
        toAccountId: deposit,
        amount: 100,
        date: '2026-03-01',
      }).expect(422);

      expect((res.body as ErrorBody).error).toBe(
        'DATE_BEFORE_STARTING_BALANCE',
      );
    });

    it('BAL-8: a debt account', async () => {
      const mortgage = await openAccount(ledger, {
        name: 'Mortgage',
        isOnBudget: false,
        type: 'LOAN',
        amount: -15000000,
        date: '2026-01-01',
      });
      const checking = await openAccount(ledger, {
        name: 'Checking',
        amount: 300000,
        date: '2026-01-01',
      });
      expect(await balanceAt(ledger, checking, '2026-01-31')).toBe(300000);
      const before =
        (await balanceAt(ledger, mortgage, '2026-01-31')) +
        (await balanceAt(ledger, checking, '2026-01-31'));

      await transferred({
        fromAccountId: checking,
        toAccountId: mortgage,
        amount: 100000,
        date: '2026-02-01',
      });

      expect(await balanceAt(ledger, mortgage, '2026-02-01')).toBe(-14900000);
      expect(await balanceAt(ledger, checking, '2026-02-01')).toBe(200000);
      const after =
        (await balanceAt(ledger, mortgage, '2026-02-01')) +
        (await balanceAt(ledger, checking, '2026-02-01'));
      expect(before).toBe(-14700000);
      expect(after).toBe(-14700000);
    });

    it("answers 422 naming the field to an account that is not the user's (D-143)", async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });

      const to = await transfer({
        fromAccountId: checking,
        toAccountId: MISSING_ID,
        amount: 100,
        date: '2026-10-20',
      }).expect(422);
      expect(to.body as ErrorBody).toMatchObject({
        error: 'UNKNOWN_ACCOUNT',
        message: expect.stringMatching(/^toAccountId: /) as unknown,
      });
      const from = await transfer({
        fromAccountId: MISSING_ID,
        toAccountId: checking,
        amount: 100,
        date: '2026-10-20',
      }).expect(422);
      expect((from.body as ErrorBody).message).toMatch(/^fromAccountId: /);
    });

    it('refuses an amount of 0 or below, and keeps the notes on both sides (K-Q10)', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const deposit = await openAccount(ledger, { name: 'Deposit' });

      for (const amount of [0, -100]) {
        const res = await transfer({
          fromAccountId: checking,
          toAccountId: deposit,
          amount,
          date: '2026-10-20',
        }).expect(400);
        expect((res.body as ErrorBody).message).toMatch(/^amount: /);
      }
      const { from, to } = await transferred({
        fromAccountId: checking,
        toAccountId: deposit,
        amount: 100,
        date: '2026-10-20',
        notes: 'Savings',
      });
      expect(from.notes).toBe('Savings');
      expect(to.notes).toBe('Savings');
    });
  });
});
