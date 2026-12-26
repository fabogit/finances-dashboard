import { Logger } from '@nestjs/common';
import request from 'supertest';
import { toDbDate } from '../src/common/calendar-date.js';
import {
  createLedgerApp,
  FIXED_USER_ID,
  LedgerApp,
  resetWithFixedUser,
} from './support/ledger.js';
import {
  balanceAt,
  createCategory,
  ErrorBody,
  openAccount,
  TransactionBody,
  TRANSACTIONS,
  writePayee,
} from './support/transactions.js';
import { MISSING_ID } from './support/ids.js';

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
        bankCategory: null,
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

    it('accepts an amount of 0 on a REGULAR transaction (D-145)', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const body = await created({
        accountId: checking,
        date: '2026-10-05',
        amount: 0,
      });
      expect(body.amount).toBe(0);
    });

    it('refuses empty notes, notes past their length, and a NUL character', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      // PostgreSQL text holds no NUL character: refused as a field, not a 500.
      for (const notes of ['   ', 'x'.repeat(501), 'rent\u0000']) {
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

  describe('editing a transaction', () => {
    const patch = (id: string, body: Record<string, unknown>) =>
      request(ledger.server).patch(`${TRANSACTIONS}/${id}`).send(body);

    it('changes the date, the amount, the category, the payee and the notes, and null clears them', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const { categoryId } = await createCategory(ledger, 'Home', 'Rent');
      const payee = await writePayee(ledger, 'Landlord');
      const rent = await created({
        accountId: checking,
        date: '2026-10-01',
        amount: -80000,
      });

      const changed = await patch(rent.id, {
        date: '2026-10-02',
        amount: -85000,
        categoryId,
        payeeId: payee,
        notes: 'October',
      }).expect(200);
      expect(changed.body).toMatchObject({
        id: rent.id,
        kind: 'REGULAR',
        date: '2026-10-02',
        amount: -85000,
        categoryId,
        payeeId: payee,
        notes: 'October',
      });

      const cleared = await patch(rent.id, {
        categoryId: null,
        payeeId: null,
        notes: null,
      }).expect(200);
      expect(cleared.body).toMatchObject({
        categoryId: null,
        payeeId: null,
        notes: null,
        amount: -85000,
      });
    });

    it('changes nothing for an empty body, not even updatedAt', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const row = await created({
        accountId: checking,
        date: '2026-10-01',
        amount: -100,
      });
      const res = await patch(row.id, {}).expect(200);
      expect(res.body).toEqual(row);
    });

    it('BAL-6: moving a transaction before the opening date is rejected', async () => {
      const fineco = await openAccount(ledger, {
        name: 'Fineco',
        amount: 100000,
        date: '2026-03-01',
      });
      const row = await created({
        accountId: fineco,
        date: '2026-03-10',
        amount: -5000,
      });

      const res = await patch(row.id, { date: '2026-02-20' }).expect(422);

      expect((res.body as ErrorBody).error).toBe(
        'DATE_BEFORE_STARTING_BALANCE',
      );
      const read = await request(ledger.server)
        .get(`${TRANSACTIONS}/${row.id}`)
        .expect(200);
      expect((read.body as TransactionBody).date).toBe('2026-03-10');
    });

    it('refuses a NUL character in the notes, and keeps them', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const rent = await created({
        accountId: checking,
        date: '2026-10-01',
        amount: -80000,
        notes: 'Rent',
      });

      // PostgreSQL text holds no NUL character: refused as a field, not a 500.
      const res = await patch(rent.id, { notes: 'Rent\u0000' }).expect(400);

      expect((res.body as ErrorBody).message).toBe(
        'notes: must not contain a NUL character',
      );
      const read = await request(ledger.server)
        .get(`${TRANSACTIONS}/${rent.id}`)
        .expect(200);
      expect((read.body as TransactionBody).notes).toBe('Rent');
    });

    it('refuses to move a transaction to another account (D-145)', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const deposit = await openAccount(ledger, { name: 'Deposit' });
      const row = await created({
        accountId: checking,
        date: '2026-10-01',
        amount: -100,
      });
      const res = await patch(row.id, { accountId: deposit }).expect(400);
      expect((res.body as ErrorBody).message).toMatch(/^accountId: /);
    });

    it('refuses a group as the category, and a category on an off-budget account (CAT-1, D-96)', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const brokerage = await openAccount(ledger, {
        name: 'Brokerage',
        isOnBudget: false,
      });
      const { groupId, categoryId } = await createCategory(
        ledger,
        'Home',
        'Utilities',
      );
      const onBudget = await created({
        accountId: checking,
        date: '2026-10-01',
        amount: -100,
      });
      const offBudget = await created({
        accountId: brokerage,
        date: '2026-10-01',
        amount: -100,
      });

      const group = await patch(onBudget.id, { categoryId: groupId }).expect(
        422,
      );
      expect((group.body as ErrorBody).error).toBe('UNKNOWN_CATEGORY');
      const off = await patch(offBudget.id, { categoryId }).expect(422);
      expect((off.body as ErrorBody).error).toBe('CATEGORY_NOT_ALLOWED');
    });

    it('answers 404 to an id no transaction has', async () => {
      const res = await patch(MISSING_ID, { notes: 'x' }).expect(404);
      expect((res.body as ErrorBody).error).toBe('TRANSACTION_NOT_FOUND');
    });
  });

  describe('deleting a transaction', () => {
    it('deletes it, and the balance is as before', async () => {
      const checking = await openAccount(ledger, {
        name: 'Checking',
        amount: 100000,
        date: '2026-10-01',
      });
      const row = await created({
        accountId: checking,
        date: '2026-10-05',
        amount: -2500,
      });

      await request(ledger.server)
        .delete(`${TRANSACTIONS}/${row.id}`)
        .expect(204);

      await request(ledger.server).get(`${TRANSACTIONS}/${row.id}`).expect(404);
      expect(await balanceAt(ledger, checking, '2026-10-31')).toBe(100000);
    });

    it('answers 404 to an id no transaction has', async () => {
      const res = await request(ledger.server)
        .delete(`${TRANSACTIONS}/${MISSING_ID}`)
        .expect(404);
      expect((res.body as ErrorBody).error).toBe('TRANSACTION_NOT_FOUND');
    });
  });

  describe('the starting balance is never written by these routes (D-65, D-69)', () => {
    it('refuses to edit or delete a starting balance, or to change a kind to it', async () => {
      const checking = await openAccount(ledger, {
        name: 'Checking',
        amount: 100000,
        date: '2026-10-01',
      });
      const { categoryId } = await createCategory(ledger, 'Home', 'Rent');
      const start = await ledger.db.transaction.findFirstOrThrow({
        where: { accountId: checking, kind: 'STARTING_BALANCE' },
      });
      const regular = await created({
        accountId: checking,
        date: '2026-10-05',
        amount: -100,
      });

      for (const body of [
        { notes: 'Opening' },
        { amount: 1 },
        { categoryId },
        { kind: 'REGULAR' },
      ]) {
        const res = await request(ledger.server)
          .patch(`${TRANSACTIONS}/${start.id}`)
          .send(body)
          .expect(409);
        expect((res.body as ErrorBody).error).toBe(
          'STARTING_BALANCE_READ_ONLY',
        );
      }
      const deleted = await request(ledger.server)
        .delete(`${TRANSACTIONS}/${start.id}`)
        .expect(409);
      expect((deleted.body as ErrorBody).error).toBe(
        'STARTING_BALANCE_READ_ONLY',
      );
      await request(ledger.server)
        .patch(`${TRANSACTIONS}/${regular.id}`)
        .send({ kind: 'STARTING_BALANCE' })
        .expect(400);

      const starts = await ledger.db.transaction.findMany({
        where: { kind: 'STARTING_BALANCE' },
      });
      expect(starts).toEqual([start]);
    });
  });

  describe('adjustments (D-69)', () => {
    /** "Checking" reconciled as in BAL-3: an ADJUSTMENT of −4.50 at 2026-10-31. */
    const reconciled = async (isOnBudget = true) => {
      const checking = await openAccount(ledger, {
        name: 'Checking',
        isOnBudget,
        amount: 123450,
        date: '2026-10-01',
      });
      const res = await request(ledger.server)
        .post(`/api/v1/accounts/${checking}/balance-adjustments`)
        .send({ balance: 123000, date: '2026-10-31' })
        .expect(200);
      const adjustment = (res.body as { adjustment: { id: string } })
        .adjustment;
      return { checking, adjustment: adjustment.id };
    };

    it('BAL-11: an adjustment converted into a regular transaction', async () => {
      const { checking, adjustment } = await reconciled();
      const { categoryId } = await createCategory(ledger, 'Bank', 'Fees');

      const refused = await request(ledger.server)
        .patch(`${TRANSACTIONS}/${adjustment}`)
        .send({ categoryId })
        .expect(422);
      expect((refused.body as ErrorBody).error).toBe('CATEGORY_NOT_ALLOWED');

      const converted = await request(ledger.server)
        .patch(`${TRANSACTIONS}/${adjustment}`)
        .send({ kind: 'REGULAR', categoryId })
        .expect(200);
      expect(converted.body).toMatchObject({
        id: adjustment,
        kind: 'REGULAR',
        amount: -450,
        date: '2026-10-31',
        categoryId,
      });
      // "October's spending includes 4.50 in Bank › Fees" is read by the
      // analytics of #95 from this REGULAR transaction and its category.
      expect(await balanceAt(ledger, checking, '2026-10-31')).toBe(123000);
    });

    it('converts on an off-budget account without a category (D-96)', async () => {
      const { adjustment } = await reconciled(false);
      const { categoryId } = await createCategory(ledger, 'Bank', 'Fees');

      const refused = await request(ledger.server)
        .patch(`${TRANSACTIONS}/${adjustment}`)
        .send({ kind: 'REGULAR', categoryId })
        .expect(422);
      expect((refused.body as ErrorBody).error).toBe('CATEGORY_NOT_ALLOWED');
      const converted = await request(ledger.server)
        .patch(`${TRANSACTIONS}/${adjustment}`)
        .send({ kind: 'REGULAR' })
        .expect(200);
      expect(converted.body).toMatchObject({
        kind: 'REGULAR',
        categoryId: null,
      });
    });

    it('edits and deletes an adjustment like a regular transaction, with no payee (D-69, balances.md § API)', async () => {
      const { checking, adjustment } = await reconciled();
      const payee = await writePayee(ledger, 'Bank');

      const noPayee = await request(ledger.server)
        .patch(`${TRANSACTIONS}/${adjustment}`)
        .send({ payeeId: payee })
        .expect(422);
      expect((noPayee.body as ErrorBody).error).toBe('PAYEE_NOT_ALLOWED');

      const edited = await request(ledger.server)
        .patch(`${TRANSACTIONS}/${adjustment}`)
        .send({ amount: -500, date: '2026-10-30', notes: 'Fees' })
        .expect(200);
      expect(edited.body).toMatchObject({
        kind: 'ADJUSTMENT',
        amount: -500,
        date: '2026-10-30',
        notes: 'Fees',
      });

      await request(ledger.server)
        .delete(`${TRANSACTIONS}/${adjustment}`)
        .expect(204);
      expect(await balanceAt(ledger, checking, '2026-10-31')).toBe(123450);
    });

    it('leaves a REGULAR transaction as it is when asked to become REGULAR', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const row = await created({
        accountId: checking,
        date: '2026-10-05',
        amount: -100,
      });
      const res = await request(ledger.server)
        .patch(`${TRANSACTIONS}/${row.id}`)
        .send({ kind: 'REGULAR' })
        .expect(200);
      expect((res.body as TransactionBody).kind).toBe('REGULAR');
    });
  });

  describe('searching transactions (D-40)', () => {
    const search = (body: Record<string, unknown>) =>
      request(ledger.server).post(`${TRANSACTIONS}/search`).send(body);

    interface PageBody {
      items: TransactionBody[];
      nextCursor: string | null;
    }

    /** The ids of every transaction the search finds, following the cursor. */
    const found = async (body: Record<string, unknown>): Promise<string[]> => {
      const ids: string[] = [];
      let cursor: string | null = null;
      do {
        const res = await search({
          ...body,
          ...(cursor ? { cursor } : {}),
        }).expect(200);
        const page = res.body as PageBody;
        ids.push(...page.items.map((item) => item.id));
        cursor = page.nextCursor;
      } while (cursor);
      return ids;
    };

    it('filters by account, kind, dates, category, payee, amount and text', async () => {
      const checking = await openAccount(ledger, {
        name: 'Checking',
        amount: 100000,
        date: '2026-09-01',
      });
      const deposit = await openAccount(ledger, {
        name: 'Deposit',
        amount: 100000,
        date: '2026-09-01',
      });
      const { categoryId } = await createCategory(ledger, 'Food', 'Groceries');
      const payee = await writePayee(ledger, 'Esselunga');
      const groceries = await created({
        accountId: checking,
        date: '2026-10-03',
        amount: -4200,
        categoryId,
        payeeId: payee,
        notes: 'Weekly',
      });
      const rent = await created({
        accountId: checking,
        date: '2026-10-05',
        amount: -80000,
      });
      const salary = await created({
        accountId: deposit,
        date: '2026-10-27',
        amount: 200000,
      });
      const starts = await ledger.db.transaction.findMany({
        where: { kind: 'STARTING_BALANCE' },
        orderBy: { createdAt: 'desc' },
      });

      expect(await found({ accountIds: [deposit] })).toEqual([
        salary.id,
        starts.find((row) => row.accountId === deposit)?.id,
      ]);
      expect(await found({ kinds: ['REGULAR'] })).toEqual([
        salary.id,
        rent.id,
        groceries.id,
      ]);
      expect(
        await found({ dateFrom: '2026-10-04', dateTo: '2026-10-27' }),
      ).toEqual([salary.id, rent.id]);
      expect(await found({ categoryIds: [categoryId] })).toEqual([
        groceries.id,
      ]);
      expect(await found({ payeeIds: [payee] })).toEqual([groceries.id]);
      expect(
        await found({ payeeIds: [payee, null], kinds: ['REGULAR'] }),
      ).toEqual([salary.id, rent.id, groceries.id]);
      expect(await found({ amountMin: -50000, amountMax: 0 })).toEqual([
        groceries.id,
      ]);
      expect(await found({ text: 'WEEK' })).toEqual([groceries.id]);
    });

    it('CAT-3: the uncategorised view is the transactions with no category', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const { categoryId } = await createCategory(ledger, 'Home', 'Rent');
      const uncategorised = await created({
        accountId: checking,
        date: '2026-10-05',
        amount: -2500,
      });
      const categorised = await created({
        accountId: checking,
        date: '2026-10-06',
        amount: -80000,
        categoryId,
      });

      expect(await found({ categoryIds: [null], kinds: ['REGULAR'] })).toEqual([
        uncategorised.id,
      ]);
      expect(
        await found({ categoryIds: [categoryId, null], kinds: ['REGULAR'] }),
      ).toEqual([categorised.id, uncategorised.id]);
    });

    it('reads % and _ in the text as plain characters', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      const percent = await created({
        accountId: checking,
        date: '2026-10-05',
        amount: -100,
        notes: 'Discount 10% off',
      });
      const underscore = await created({
        accountId: checking,
        date: '2026-10-06',
        amount: -100,
        notes: 'ref_42',
      });
      await created({
        accountId: checking,
        date: '2026-10-07',
        amount: -100,
        notes: 'Discount 10 percent, ref 42',
      });
      await ledger.db.transaction.update({
        where: { id: percent.id },
        data: { description: 'POS 10%' },
      });

      expect(await found({ text: '10%' })).toEqual([percent.id]);
      expect(await found({ text: 'f_4' })).toEqual([underscore.id]);
      expect(await found({ text: 'pos 10' })).toEqual([percent.id]);
    });

    it('answers the newest first, a page at a time, without gaps or repeats', async () => {
      const checking = await openAccount(ledger, {
        name: 'Checking',
        date: '2026-09-01',
      });
      // Two on the same day: the one entered later comes first.
      const first = await created({
        accountId: checking,
        date: '2026-10-05',
        amount: -1,
      });
      const second = await created({
        accountId: checking,
        date: '2026-10-05',
        amount: -2,
      });
      const older = await created({
        accountId: checking,
        date: '2026-10-01',
        amount: -3,
      });
      const newer = await created({
        accountId: checking,
        date: '2026-10-09',
        amount: -4,
      });

      const page1 = (await search({ kinds: ['REGULAR'], limit: 3 }).expect(200))
        .body as PageBody;
      expect(page1.items.map((item) => item.id)).toEqual([
        newer.id,
        second.id,
        first.id,
      ]);
      expect(page1.nextCursor).toEqual(expect.any(String));
      const page2 = (
        await search({
          kinds: ['REGULAR'],
          limit: 3,
          cursor: page1.nextCursor,
        }).expect(200)
      ).body as PageBody;
      expect(page2.items.map((item) => item.id)).toEqual([older.id]);
      expect(page2.nextCursor).toBeNull();
      expect(await found({ kinds: ['REGULAR'], limit: 1 })).toEqual([
        newer.id,
        second.id,
        first.id,
        older.id,
      ]);
    });

    it('refuses a cursor it did not write, and dates out of order', async () => {
      for (const cursor of [
        'nonsense',
        Buffer.from('{"d":1}').toString('base64url'),
      ]) {
        const res = await search({ cursor }).expect(400);
        expect((res.body as ErrorBody).message).toMatch(/^cursor: /);
      }
      const dates = await search({
        dateFrom: '2026-10-05',
        dateTo: '2026-10-01',
      }).expect(400);
      expect((dates.body as ErrorBody).message).toMatch(/^dateTo: /);
      await search({ limit: 0 }).expect(400);
      await search({ limit: 201 }).expect(400);
      // PostgreSQL text holds no NUL character: refused as a field, not a 500.
      const nul = await search({ text: 'a\u0000b' }).expect(400);
      expect((nul.body as ErrorBody).message).toMatch(/^text: /);
      // Four kinds at most: a list of them repeated is no wider a filter.
      const kinds = await search({ kinds: Array(5).fill('REGULAR') }).expect(
        400,
      );
      expect((kinds.body as ErrorBody).message).toMatch(/^kinds: /);
    });

    it('refuses a NUL character in a cursor, which its decoding would drop', async () => {
      const checking = await openAccount(ledger, { name: 'Checking' });
      for (const date of ['2026-10-01', '2026-10-02']) {
        await created({ accountId: checking, date, amount: -1 });
      }
      const { nextCursor } = (await search({ limit: 1 }).expect(200))
        .body as PageBody;
      const cursor = `${nextCursor}\u0000`;

      // Without the check, base64url skips the NUL and the page is answered.
      const res = await search({ limit: 1, cursor }).expect(400);

      expect((res.body as ErrorBody).message).toBe(
        'cursor: must not contain a NUL character',
      );
    });

    it('orders by id the rows of one day written at the same instant, without gaps or repeats', async () => {
      const checking = await openAccount(ledger, {
        name: 'Checking',
        date: '2026-09-01',
      });
      // Written together, as an import (#93) does: the same createdAt.
      const createdAt = new Date('2026-11-01T08:00:00.000Z');
      await ledger.db.transaction.createMany({
        data: [1, 2, 3, 4, 5].map((n) => ({
          userId: FIXED_USER_ID,
          accountId: checking,
          kind: 'REGULAR' as const,
          date: toDbDate('2026-10-05'),
          amount: -n,
          createdAt,
        })),
      });
      const ids = (
        await ledger.db.transaction.findMany({
          where: { accountId: checking, kind: 'REGULAR' },
          select: { id: true },
        })
      )
        .map((row) => row.id)
        .sort()
        .reverse();

      expect(await found({ kinds: ['REGULAR'], limit: 2 })).toEqual(ids);
    });
  });
});
