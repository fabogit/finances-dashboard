import { Logger } from '@nestjs/common';
import request from 'supertest';
import {
  createLedgerApp,
  LedgerApp,
  resetWithFixedUser,
} from './support/ledger.js';
import {
  balanceAt,
  createCategory,
  ErrorBody,
  MISSING_ID,
  openAccount,
  TransactionBody,
  TRANSACTIONS,
  writePayee,
} from './support/transactions.js';

// The examples of the balances and categories flows that a transaction route
// covers (documents/flows/balances.md, categories.md), and the rules of a
// transaction's kind (D-25, D-65, D-69, D-96), on the real application.
describe('Transactions (E2E)', () => {
  let ledger: LedgerApp;

  const create = (body: Record<string, unknown>) =>
    request(ledger.server).post(TRANSACTIONS).send(body);

  /** Creates a transaction through the API and answers it. */
  const created = async (
    body: Record<string, unknown>,
  ): Promise<TransactionBody> =>
    (await create(body).expect(201)).body as TransactionBody;

  beforeAll(async () => {
    // BAL-10: today is 2026-11-09 in the user's time zone (Europe/Rome).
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

  describe('creating and reading a transaction', () => {
    it('creates a REGULAR transaction and reads it back', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const payee = await writePayee(ledger, 'Esselunga');
      const { categoryId } = await createCategory(ledger, 'Food', 'Groceries');

      const body = await created({
        accountId: checking,
        date: '2026-10-05',
        amount: -4250,
        categoryId,
        payeeId: payee,
        notes: '  Weekly shopping  ',
      });

      expect(body).toMatchObject({
        accountId: checking,
        kind: 'REGULAR',
        date: '2026-10-05',
        time: null,
        amount: -4250,
        categoryId,
        payeeId: payee,
        notes: 'Weekly shopping',
        transferId: null,
        transferAccountId: null,
        description: null,
        importedPayee: null,
      });
      const read = await request(ledger.server)
        .get(`${TRANSACTIONS}/${body.id}`)
        .expect(200);
      expect(read.body).toEqual(body);
    });

    it('answers 404 TRANSACTION_NOT_FOUND to an id no transaction has', async () => {
      const res = await request(ledger.server)
        .get(`${TRANSACTIONS}/${MISSING_ID}`)
        .expect(404);
      expect((res.body as ErrorBody).error).toBe('TRANSACTION_NOT_FOUND');
    });

    it('refuses a kind: a transaction is created REGULAR (D-25)', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      for (const kind of ['STARTING_BALANCE', 'TRANSFER', 'ADJUSTMENT']) {
        const res = await create({
          accountId: checking,
          date: '2026-10-05',
          amount: -100,
          kind,
        }).expect(400);
        expect((res.body as ErrorBody).message).toMatch(/^kind: /);
      }
      expect(await ledger.db.transaction.count()).toBe(1);
    });

    it('BAL-6: a transaction before the opening date is rejected', async () => {
      const fineco = await openAccount(ledger, {
        name: 'Fineco',
        amount: 100000,
        date: '2026-03-01',
      });

      const res = await create({
        accountId: fineco,
        date: '2026-02-20',
        amount: -5000,
      }).expect(422);

      expect((res.body as ErrorBody).error).toBe(
        'DATE_BEFORE_STARTING_BALANCE',
      );
      expect((res.body as ErrorBody).message).toMatch(/^date: /);
      expect(await ledger.db.transaction.count()).toBe(1);
      // On the date of the starting balance it is accepted (D-65).
      await created({ accountId: fineco, date: '2026-03-01', amount: -5000 });
    });

    it('BAL-10: a future-dated transaction counts from its own date', async () => {
      const checking = await openAccount(ledger, {
        name: 'Checking',
        amount: 100000,
        date: '2026-10-01',
      });

      await created({
        accountId: checking,
        date: '2026-11-15',
        amount: -10000,
      });

      const current = await request(ledger.server)
        .get(`/api/v1/accounts/${checking}`)
        .expect(200);
      expect((current.body as { balance: number }).balance).toBe(100000);
      expect(await balanceAt(ledger, checking, '2026-11-15')).toBe(90000);
    });

    it('CAT-1: a transaction can only be on a category', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const { groupId, categoryId } = await createCategory(
        ledger,
        'Home',
        'Utilities',
      );

      const onCategory = await created({
        accountId: checking,
        date: '2026-10-05',
        amount: -6000,
        categoryId,
      });
      expect(onCategory.categoryId).toBe(categoryId);

      const res = await create({
        accountId: checking,
        date: '2026-10-05',
        amount: -4000,
        categoryId: groupId,
      }).expect(422);
      expect((res.body as ErrorBody).error).toBe('UNKNOWN_CATEGORY');
      expect((res.body as ErrorBody).message).toMatch(/^categoryId: /);
      expect(await ledger.db.transaction.count()).toBe(2);
    });

    it('CAT-3: uncategorised is the absence of a category', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });

      const body = await created({
        accountId: checking,
        date: '2026-10-05',
        amount: -2500,
      });

      expect(body.categoryId).toBeNull();
      expect(await ledger.db.category.count()).toBe(0);
    });

    it('D-96: a transaction of an off-budget account has no category', async () => {
      const brokerage = await openAccount(ledger, {
        name: 'Brokerage',
        isOnBudget: false,
        type: 'INVESTMENT',
      });
      const { categoryId } = await createCategory(ledger, 'Savings', 'Fees');

      const res = await create({
        accountId: brokerage,
        date: '2026-10-05',
        amount: -500,
        categoryId,
      }).expect(422);

      expect((res.body as ErrorBody).error).toBe('CATEGORY_NOT_ALLOWED');
      expect((res.body as ErrorBody).message).toMatch(/^categoryId: /);
      await created({ accountId: brokerage, date: '2026-10-05', amount: -500 });
    });

    it('answers 422 naming the field to an account or a payee that does not exist (D-143)', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });

      const account = await create({
        accountId: MISSING_ID,
        date: '2026-10-05',
        amount: -100,
      }).expect(422);
      expect(account.body as ErrorBody).toMatchObject({
        error: 'UNKNOWN_ACCOUNT',
        message: expect.stringMatching(/^accountId: /) as unknown,
      });

      const payee = await create({
        accountId: checking,
        date: '2026-10-05',
        amount: -100,
        payeeId: MISSING_ID,
      }).expect(422);
      expect(payee.body as ErrorBody).toMatchObject({
        error: 'UNKNOWN_PAYEE',
        message: expect.stringMatching(/^payeeId: /) as unknown,
      });
      expect(await ledger.db.transaction.count()).toBe(1);
    });

    it('accepts an amount of 0 on a REGULAR transaction (K-Q10)', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const body = await created({
        accountId: checking,
        date: '2026-10-05',
        amount: 0,
      });
      expect(body.amount).toBe(0);
    });

    it('refuses empty notes, and notes past their length (R3)', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      for (const notes of ['   ', 'x'.repeat(501)]) {
        const res = await create({
          accountId: checking,
          date: '2026-10-05',
          amount: -100,
          notes,
        }).expect(400);
        expect((res.body as ErrorBody).message).toMatch(/^notes: /);
      }
    });
  });
});
