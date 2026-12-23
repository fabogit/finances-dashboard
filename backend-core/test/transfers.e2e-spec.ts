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
  netWorth,
  openAccount,
  TRANSFERS,
  TransactionBody,
  TRANSACTIONS,
  TransferBody,
  writePayee,
} from './support/transactions.js';
import { MISSING_ID } from './support/ids.js';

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

    it('refuses an amount of 0 or below, and keeps the notes on both sides (D-145)', async () => {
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

    it('refuses a NUL character in the notes', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const deposit = await openAccount(ledger, { name: 'Deposit' });

      // PostgreSQL text holds no NUL character: refused as a field, not a 500.
      const res = await transfer({
        fromAccountId: checking,
        toAccountId: deposit,
        amount: 100,
        date: '2026-10-20',
        notes: 'Sav\u0000ings',
      }).expect(400);

      expect((res.body as ErrorBody).message).toBe(
        'notes: must not contain a NUL character',
      );
      expect(
        await ledger.db.transaction.count({ where: { kind: 'TRANSFER' } }),
      ).toBe(0);
    });
  });

  describe('from an existing transaction (POST /transfers/from-transaction)', () => {
    const fromTransaction = (body: Record<string, unknown>) =>
      request(ledger.server).post(`${TRANSFERS}/from-transaction`).send(body);

    /** Creates a REGULAR transaction through the API and answers it. */
    const regular = async (
      body: Record<string, unknown>,
    ): Promise<TransactionBody> =>
      (await request(ledger.server).post(TRANSACTIONS).send(body).expect(201))
        .body as TransactionBody;

    it('turns a transaction into the first side and generates the counterpart', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const deposit = await openAccount(ledger, { name: 'Deposit' });
      const { categoryId } = await createCategory(ledger, 'Home', 'Other');
      const payee = await writePayee(ledger, 'Bank transfer');
      const row = await regular({
        accountId: checking,
        date: '2026-10-05',
        amount: -8000,
        categoryId,
        payeeId: payee,
        notes: 'To savings',
      });

      const res = await fromTransaction({
        transactionId: row.id,
        accountId: deposit,
      }).expect(201);

      const { from, to } = res.body as TransferBody;
      expect(from).toMatchObject({
        id: row.id,
        accountId: checking,
        kind: 'TRANSFER',
        amount: -8000,
        date: '2026-10-05',
        // Between two on-budget accounts: no category (D-28), no payee (D-72).
        categoryId: null,
        payeeId: null,
        notes: 'To savings',
        transferId: to.id,
      });
      expect(to).toMatchObject({
        accountId: deposit,
        kind: 'TRANSFER',
        amount: 8000,
        date: '2026-10-05',
        categoryId: null,
        payeeId: null,
        notes: 'To savings',
        transferId: row.id,
      });
    });

    it('keeps the category of the on-budget side of a transfer that crosses the boundary (D-71)', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const brokerage = await openAccount(ledger, {
        name: 'Brokerage',
        isOnBudget: false,
      });
      const { categoryId } = await createCategory(
        ledger,
        'Savings',
        'Investments',
      );
      const row = await regular({
        accountId: checking,
        date: '2026-10-15',
        amount: -30000,
        categoryId,
      });

      const res = await fromTransaction({
        transactionId: row.id,
        accountId: brokerage,
      }).expect(201);

      const { from, to } = res.body as TransferBody;
      expect(from.categoryId).toBe(categoryId);
      expect(to.categoryId).toBeNull();
    });

    it('puts the category of the body on the on-budget side, and only across the boundary', async () => {
      const brokerage = await openAccount(ledger, {
        name: 'Brokerage',
        isOnBudget: false,
      });
      const checking = await openAccount(ledger, { name: 'Checking' });
      const deposit = await openAccount(ledger, { name: 'Deposit' });
      const { categoryId } = await createCategory(
        ledger,
        'Income',
        'Investment income',
        true,
      );
      const sale = await regular({
        accountId: brokerage,
        date: '2026-10-20',
        amount: -100000,
      });
      const toSavings = await regular({
        accountId: checking,
        date: '2026-10-20',
        amount: -100,
      });

      const res = await fromTransaction({
        transactionId: sale.id,
        accountId: checking,
        categoryId,
      }).expect(201);
      const { from, to } = res.body as TransferBody;
      expect(to).toMatchObject({ accountId: checking, categoryId });
      expect(from.categoryId).toBeNull();

      // The other way: the transaction itself is the on-budget side.
      const purchase = await regular({
        accountId: checking,
        date: '2026-10-21',
        amount: -30000,
      });
      const invested = (
        await fromTransaction({
          transactionId: purchase.id,
          accountId: brokerage,
          categoryId,
        }).expect(201)
      ).body as TransferBody;
      expect(invested.from).toMatchObject({ id: purchase.id, categoryId });
      expect(invested.to).toMatchObject({
        accountId: brokerage,
        categoryId: null,
      });

      const refused = await fromTransaction({
        transactionId: toSavings.id,
        accountId: deposit,
        categoryId,
      }).expect(422);
      expect((refused.body as ErrorBody).error).toBe('CATEGORY_NOT_ALLOWED');
    });

    it("D-114: rejects a counterpart before the other account's starting balance", async () => {
      const checking = await openAccount(ledger, {
        name: 'Checking',
        date: '2026-01-01',
      });
      const deposit = await openAccount(ledger, {
        name: 'Deposit',
        date: '2026-06-01',
      });
      const row = await regular({
        accountId: checking,
        date: '2026-03-01',
        amount: -30000,
      });

      const res = await fromTransaction({
        transactionId: row.id,
        accountId: deposit,
      }).expect(422);

      expect((res.body as ErrorBody).error).toBe(
        'COUNTERPART_BEFORE_STARTING_BALANCE',
      );
      expect((res.body as ErrorBody).message).toContain('Deposit');
      expect((res.body as ErrorBody).message).toMatch(/^accountId: /);
      const read = await request(ledger.server)
        .get(`${TRANSACTIONS}/${row.id}`)
        .expect(200);
      expect((read.body as TransactionBody).kind).toBe('REGULAR');
    });

    it('refuses the same account, what is not a REGULAR transaction, and 0 (TRF-8, D-145)', async () => {
      const checking = await openAccount(ledger, {
        name: 'Checking',
        amount: 100000,
        date: '2026-10-01',
      });
      const deposit = await openAccount(ledger, { name: 'Deposit' });
      const row = await regular({
        accountId: checking,
        date: '2026-10-05',
        amount: -100,
      });
      const zero = await regular({
        accountId: checking,
        date: '2026-10-05',
        amount: 0,
      });
      const start = await ledger.db.transaction.findFirstOrThrow({
        where: { accountId: checking, kind: 'STARTING_BALANCE' },
      });
      const adjustment = (
        (
          await request(ledger.server)
            .post(`/api/v1/accounts/${checking}/balance-adjustments`)
            .send({ balance: 50000, date: '2026-10-31' })
            .expect(200)
        ).body as { adjustment: { id: string } }
      ).adjustment.id;
      const { from } = await transferred({
        fromAccountId: checking,
        toAccountId: deposit,
        amount: 100,
        date: '2026-10-10',
      });

      const same = await fromTransaction({
        transactionId: row.id,
        accountId: checking,
      }).expect(422);
      expect((same.body as ErrorBody).error).toBe('TRANSFER_SAME_ACCOUNT');
      for (const id of [start.id, adjustment, from.id]) {
        const res = await fromTransaction({
          transactionId: id,
          accountId: deposit,
        }).expect(422);
        expect((res.body as ErrorBody).error).toBe('NOT_TRANSFERABLE');
      }
      const nothing = await fromTransaction({
        transactionId: zero.id,
        accountId: deposit,
      }).expect(422);
      expect((nothing.body as ErrorBody).error).toBe('TRANSFER_AMOUNT_ZERO');
      expect((nothing.body as ErrorBody).message).toMatch(/^transactionId: /);
    });

    it('refuses the one amount whose opposite does not fit, here and on a side (D-59, D-145)', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const deposit = await openAccount(ledger, { name: 'Deposit' });
      const row = await regular({
        accountId: checking,
        date: '2026-10-05',
        amount: -2_147_483_648,
      });
      const { from } = await transferred({
        fromAccountId: checking,
        toAccountId: deposit,
        amount: 100,
        date: '2026-10-10',
      });

      const turned = await fromTransaction({
        transactionId: row.id,
        accountId: deposit,
      }).expect(422);
      expect(turned.body).toMatchObject({
        error: 'TRANSFER_AMOUNT_OUT_OF_RANGE',
        message: expect.stringMatching(/^transactionId: /) as string,
      });
      const edited = await request(ledger.server)
        .patch(`${TRANSACTIONS}/${from.id}`)
        .send({ amount: -2_147_483_648 })
        .expect(422);
      expect(edited.body).toMatchObject({
        error: 'TRANSFER_AMOUNT_OUT_OF_RANGE',
        message: expect.stringMatching(/^amount: /) as string,
      });
    });

    it("answers 422 naming the field to a transaction or an account that is not the user's (D-143)", async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const row = await regular({
        accountId: checking,
        date: '2026-10-05',
        amount: -100,
      });

      const transaction = await fromTransaction({
        transactionId: MISSING_ID,
        accountId: checking,
      }).expect(422);
      expect(transaction.body as ErrorBody).toMatchObject({
        error: 'UNKNOWN_TRANSACTION',
        message: expect.stringMatching(/^transactionId: /) as unknown,
      });
      const account = await fromTransaction({
        transactionId: row.id,
        accountId: MISSING_ID,
      }).expect(422);
      expect(account.body as ErrorBody).toMatchObject({
        error: 'UNKNOWN_ACCOUNT',
        message: expect.stringMatching(/^accountId: /) as unknown,
      });
    });
  });

  describe('linking two transactions (POST /transfers/links)', () => {
    const link = (transactionIds: string[]) =>
      request(ledger.server)
        .post(`${TRANSFERS}/links`)
        .send({ transactionIds });

    const regular = async (
      body: Record<string, unknown>,
    ): Promise<TransactionBody> =>
      (await request(ledger.server).post(TRANSACTIONS).send(body).expect(201))
        .body as TransactionBody;

    const read = async (id: string): Promise<TransactionBody> =>
      (await request(ledger.server).get(`${TRANSACTIONS}/${id}`).expect(200))
        .body as TransactionBody;

    it('TRF-10: links two transactions with opposite amounts, without their categories, keeping their dates', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const deposit = await openAccount(ledger, { name: 'Deposit' });
      const { categoryId } = await createCategory(ledger, 'Home', 'Other');
      const payee = await writePayee(ledger, 'Bank transfer');
      const out = await regular({
        accountId: checking,
        date: '2026-10-03',
        amount: -20000,
        categoryId,
        payeeId: payee,
      });
      const into = await regular({
        accountId: deposit,
        date: '2026-10-04',
        amount: 20000,
        categoryId,
      });

      const res = await link([into.id, out.id]).expect(200);

      const { from, to } = res.body as TransferBody;
      expect(from).toMatchObject({
        id: out.id,
        accountId: checking,
        kind: 'TRANSFER',
        date: '2026-10-03',
        amount: -20000,
        categoryId: null,
        payeeId: null,
        transferId: into.id,
        transferAccountId: deposit,
      });
      expect(to).toMatchObject({
        id: into.id,
        accountId: deposit,
        kind: 'TRANSFER',
        date: '2026-10-04',
        amount: 20000,
        categoryId: null,
        payeeId: null,
        transferId: out.id,
        transferAccountId: checking,
      });
    });

    it('TRF-10: refuses amounts that are not opposite, two zeros included, and changes nothing (D-145)', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const deposit = await openAccount(ledger, { name: 'Deposit' });
      const out = await regular({
        accountId: checking,
        date: '2026-10-03',
        amount: -20000,
      });
      const into = await regular({
        accountId: deposit,
        date: '2026-10-04',
        amount: 15000,
      });
      const zeroOut = await regular({
        accountId: checking,
        date: '2026-10-05',
        amount: 0,
      });
      const zeroIn = await regular({
        accountId: deposit,
        date: '2026-10-05',
        amount: 0,
      });

      for (const pair of [
        [out.id, into.id],
        [zeroOut.id, zeroIn.id],
      ]) {
        const res = await link(pair).expect(422);
        expect((res.body as ErrorBody).error).toBe('AMOUNTS_NOT_OPPOSITE');
      }
      for (const row of [out, into, zeroOut, zeroIn]) {
        expect(await read(row.id)).toMatchObject({
          kind: 'REGULAR',
          transferId: null,
        });
      }
    });

    it('D-146: gives both sides the notes of the one that has them, and refuses two different notes', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const deposit = await openAccount(ledger, { name: 'Deposit' });
      const pair = async (outNotes?: string, inNotes?: string) => [
        await regular({
          accountId: checking,
          date: '2026-10-03',
          amount: -20000,
          notes: outNotes,
        }),
        await regular({
          accountId: deposit,
          date: '2026-10-04',
          amount: 20000,
          notes: inNotes,
        }),
      ];

      const [out, into] = await pair(undefined, 'Emergency fund');
      const linked = (await link([out.id, into.id]).expect(200))
        .body as TransferBody;
      expect(linked.from.notes).toBe('Emergency fund');
      expect(linked.to.notes).toBe('Emergency fund');

      const [same1, same2] = await pair('Savings', 'Savings');
      const same = (await link([same1.id, same2.id]).expect(200))
        .body as TransferBody;
      expect([same.from.notes, same.to.notes]).toEqual(['Savings', 'Savings']);

      const [a, b] = await pair('note A', 'note B');
      const refused = await link([a.id, b.id]).expect(422);
      expect(refused.body as ErrorBody).toMatchObject({
        error: 'NOTES_DIFFER',
        message: expect.stringMatching(/^transactionIds: /) as unknown,
      });
      expect(await read(a.id)).toMatchObject({
        kind: 'REGULAR',
        notes: 'note A',
      });
      expect(await read(b.id)).toMatchObject({
        kind: 'REGULAR',
        notes: 'note B',
      });
    });

    it('keeps the category of the on-budget side of a link that crosses the boundary (D-71)', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const brokerage = await openAccount(ledger, {
        name: 'Brokerage',
        isOnBudget: false,
      });
      const { categoryId } = await createCategory(
        ledger,
        'Savings',
        'Investments',
      );
      const out = await regular({
        accountId: checking,
        date: '2026-10-15',
        amount: -30000,
        categoryId,
      });
      const into = await regular({
        accountId: brokerage,
        date: '2026-10-15',
        amount: 30000,
      });

      const res = await link([out.id, into.id]).expect(200);

      const { from, to } = res.body as TransferBody;
      expect(from).toMatchObject({ id: out.id, categoryId });
      expect(to).toMatchObject({ id: into.id, categoryId: null });
    });

    it('refuses two transactions of one account and what is not a REGULAR transaction (TRF-8, D-145)', async () => {
      const checking = await openAccount(ledger, {
        name: 'Checking',
        amount: 100000,
        date: '2026-10-01',
      });
      const deposit = await openAccount(ledger, {
        name: 'Deposit',
        amount: -100000,
        date: '2026-10-01',
      });
      const savings = await openAccount(ledger, { name: 'Savings' });
      const out = await regular({
        accountId: checking,
        date: '2026-10-05',
        amount: -100,
      });
      const back = await regular({
        accountId: checking,
        date: '2026-10-06',
        amount: 100,
      });
      const into = await regular({
        accountId: deposit,
        date: '2026-10-06',
        amount: 100,
      });
      const depositStart = await ledger.db.transaction.findFirstOrThrow({
        where: { accountId: deposit, kind: 'STARTING_BALANCE' },
      });
      const { from } = await transferred({
        fromAccountId: savings,
        toAccountId: deposit,
        amount: 100,
        date: '2026-10-10',
      });

      const same = await link([out.id, back.id]).expect(422);
      expect((same.body as ErrorBody).error).toBe('TRANSFER_SAME_ACCOUNT');
      // One transaction twice is a body of the wrong shape.
      for (const pair of [
        [out.id, out.id],
        [out.id, out.id.toUpperCase()],
      ]) {
        const res = await link(pair).expect(400);
        expect((res.body as ErrorBody).message).toMatch(/^transactionIds: /);
      }
      // The starting balance of Deposit is −1,000.00, opposite to Checking's.
      const checkingStart = await ledger.db.transaction.findFirstOrThrow({
        where: { accountId: checking, kind: 'STARTING_BALANCE' },
      });
      for (const pair of [
        [checkingStart.id, depositStart.id],
        [out.id, from.id],
      ]) {
        const res = await link(pair).expect(422);
        expect((res.body as ErrorBody).error).toBe('NOT_TRANSFERABLE');
      }
      expect(await read(out.id)).toMatchObject({ kind: 'REGULAR' });
      expect(await read(into.id)).toMatchObject({ kind: 'REGULAR' });
    });

    it("answers 422 naming the field to a transaction that is not the user's, and 400 to anything but two ids (D-143)", async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const out = await regular({
        accountId: checking,
        date: '2026-10-05',
        amount: -100,
      });

      const res = await link([out.id, MISSING_ID]).expect(422);
      expect(res.body as ErrorBody).toMatchObject({
        error: 'UNKNOWN_TRANSACTION',
        message: expect.stringMatching(/^transactionIds\.1: /) as unknown,
      });
      await link([out.id]).expect(400);
      await link([out.id, MISSING_ID, MISSING_ID]).expect(400);
    });
  });

  describe('a side, through the transaction routes', () => {
    const patch = (id: string, body: Record<string, unknown>) =>
      request(ledger.server).patch(`${TRANSACTIONS}/${id}`).send(body);

    const read = (id: string) =>
      request(ledger.server).get(`${TRANSACTIONS}/${id}`);

    /** The transfer of TRF-1: 500.00 from Checking to Deposit on 2026-10-10. */
    const trf1 = async () => {
      const checking = await openAccount(ledger, {
        name: 'Checking',
        amount: 200000,
      });
      const deposit = await openAccount(ledger, {
        name: 'Deposit',
        type: 'SAVINGS',
        amount: 100000,
      });
      const pair = await transferred({
        fromAccountId: checking,
        toAccountId: deposit,
        amount: 50000,
        date: '2026-10-10',
      });
      return { checking, deposit, ...pair };
    };

    it('TRF-5: deleting one side deletes both, and the balances are as before the transfer', async () => {
      const { checking, deposit, from, to } = await trf1();

      await request(ledger.server)
        .delete(`${TRANSACTIONS}/${to.id}`)
        .expect(204);

      await read(to.id).expect(404);
      await read(from.id).expect(404);
      expect(await balanceAt(ledger, checking, '2026-10-31')).toBe(200000);
      expect(await balanceAt(ledger, deposit, '2026-10-31')).toBe(100000);
    });

    it('TRF-9: the amount and the notes in sync, the date of each side its own (D-73)', async () => {
      const { from, to } = await trf1();

      const amount = await patch(from.id, { amount: -45000 }).expect(200);
      expect(amount.body as TransactionBody).toMatchObject({ amount: -45000 });
      expect((await read(to.id).expect(200)).body).toMatchObject({
        amount: 45000,
      });

      await patch(from.id, { notes: 'Emergency fund' }).expect(200);
      expect((await read(to.id).expect(200)).body).toMatchObject({
        notes: 'Emergency fund',
      });

      await patch(to.id, { date: '2026-10-11' }).expect(200);
      expect((await read(to.id).expect(200)).body).toMatchObject({
        date: '2026-10-11',
      });
      expect((await read(from.id).expect(200)).body).toMatchObject({
        date: '2026-10-10',
        amount: -45000,
        notes: 'Emergency fund',
      });
    });

    it('refuses a payee, a category between two on-budget accounts, 0 and a conversion on a side (D-72, D-71, D-145)', async () => {
      const { from, to } = await trf1();
      const payee = await writePayee(ledger, 'Bank transfer');
      const { categoryId } = await createCategory(ledger, 'Home', 'Other');

      const refusals: [Record<string, unknown>, number, string][] = [
        [{ payeeId: payee }, 422, 'PAYEE_NOT_ALLOWED'],
        [{ categoryId }, 422, 'CATEGORY_NOT_ALLOWED'],
        [{ amount: 0 }, 422, 'TRANSFER_AMOUNT_ZERO'],
        [{ kind: 'REGULAR' }, 409, 'KIND_NOT_CONVERTIBLE'],
      ];
      for (const [body, status, error] of refusals) {
        const res = await patch(from.id, body).expect(status);
        expect((res.body as ErrorBody).error).toBe(error);
      }
      for (const [id, amount] of [
        [from.id, -50000],
        [to.id, 50000],
      ] as const) {
        expect((await read(id).expect(200)).body).toMatchObject({
          kind: 'TRANSFER',
          amount,
          payeeId: null,
          categoryId: null,
        });
      }
    });

    it('takes a category only on the on-budget side of a crossing, and the change stays on that side (D-71, D-73)', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const brokerage = await openAccount(ledger, {
        name: 'Brokerage',
        isOnBudget: false,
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
      });

      await patch(from.id, { categoryId }).expect(200);
      const refused = await patch(to.id, { categoryId }).expect(422);
      expect((refused.body as ErrorBody).error).toBe('CATEGORY_NOT_ALLOWED');

      expect((await read(from.id).expect(200)).body).toMatchObject({
        categoryId,
      });
      expect((await read(to.id).expect(200)).body).toMatchObject({
        categoryId: null,
      });
      await patch(from.id, { categoryId: null }).expect(200);
      expect((await read(from.id).expect(200)).body).toMatchObject({
        categoryId: null,
      });
    });
  });
});
