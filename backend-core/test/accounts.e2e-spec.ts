import { Logger } from '@nestjs/common';
import request from 'supertest';
import { resetDatabase } from './support/database.js';
import {
  createLedgerApp,
  LedgerApp,
  resetWithFixedUser,
  writeTransaction,
} from './support/ledger.js';
import { MISSING_ID } from './support/transactions.js';

const ACCOUNTS = '/api/v1/accounts';

/** The body of an opening; the example's fields override these. */
const opening = (overrides: Record<string, unknown> = {}) => ({
  name: 'Fineco',
  type: 'CHECKING',
  isOnBudget: true,
  startingBalance: { amount: 100000, date: '2026-03-01' },
  ...overrides,
});

interface AccountBody {
  id: string;
  name: string;
  type: string;
  isOnBudget: boolean;
  currency: string;
  institution: string | null;
  defaultImportTemplateId: string | null;
  closedAt: string | null;
  startingBalance: { amount: number; date: string };
  balance: number;
  createdAt: string;
  updatedAt: string;
}

// The accounts of the fixed user, through the HTTP API (balances.md). Today
// is 2026-11-09 in Rome unless a test moves the clock.
describe('Accounts (E2E)', () => {
  let ledger: LedgerApp;

  const open = async (body: Record<string, unknown>): Promise<AccountBody> => {
    const res = await request(ledger.server)
      .post(ACCOUNTS)
      .send(body)
      .expect(201);
    return res.body as AccountBody;
  };

  const balanceAt = async (id: string, date?: string): Promise<number> => {
    const res = await request(ledger.server)
      .get(`${ACCOUNTS}/${id}/balance`)
      .query(date ? { date } : {})
      .expect(200);
    return (res.body as { balance: number }).balance;
  };

  beforeAll(async () => {
    ledger = await createLedgerApp(new Date('2026-11-09T12:00:00.000Z'));
  });

  beforeEach(async () => {
    await resetWithFixedUser(ledger.db);
    ledger.clock.set(new Date('2026-11-09T12:00:00.000Z'));
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await ledger.app.close();
    await ledger.db.$disconnect();
  });

  describe('Opening an account', () => {
    it('BAL-5: a starting balance is a STARTING_BALANCE transaction with no category', async () => {
      const card = await open(
        opening({
          name: 'Card',
          type: 'CREDIT_CARD',
          startingBalance: { amount: 20000, date: '2026-10-01' },
        }),
      );

      expect(card).toEqual({
        id: expect.any(String) as string,
        name: 'Card',
        type: 'CREDIT_CARD',
        isOnBudget: true,
        currency: 'EUR',
        institution: null,
        defaultImportTemplateId: null,
        closedAt: null,
        startingBalance: { amount: 20000, date: '2026-10-01' },
        balance: 20000,
        createdAt: expect.any(String) as string,
        updatedAt: expect.any(String) as string,
      });
      const rows = await ledger.db.transaction.findMany({
        where: { accountId: card.id },
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        kind: 'STARTING_BALANCE',
        amount: 20000,
        date: new Date('2026-10-01T00:00:00.000Z'),
        categoryId: null,
        payeeId: null,
      });
      expect(await balanceAt(card.id, '2026-10-01')).toBe(20000);
      // October's income leaves it out because of its kind (D-25): the income
      // side is the analytics' to test (#95).
    });

    it('BAL-8: a LOAN opened with a negative starting balance has a negative balance', async () => {
      const mortgage = await open(
        opening({
          name: 'Mortgage',
          type: 'LOAN',
          isOnBudget: false,
          startingBalance: { amount: -15_000_000, date: '2026-01-01' },
        }),
      );

      expect(mortgage.isOnBudget).toBe(false);
      expect(mortgage.balance).toBe(-15_000_000);
      expect(await balanceAt(mortgage.id, '2026-01-01')).toBe(-15_000_000);
    });

    it('opens an account with a starting balance of zero on its date', async () => {
      const spare = await open(
        opening({
          name: 'Spare',
          startingBalance: { amount: 0, date: '2026-05-01' },
        }),
      );

      expect(spare.startingBalance).toEqual({ amount: 0, date: '2026-05-01' });
      expect(
        await ledger.db.transaction.count({
          where: { accountId: spare.id, kind: 'STARTING_BALANCE' },
        }),
      ).toBe(1);
    });

    it('opens an account whose starting balance is dated after today', async () => {
      const future = await open(
        opening({ startingBalance: { amount: 5000, date: '2027-01-01' } }),
      );

      // The current balance stops at today (D-66).
      expect(future.balance).toBe(0);
      expect(await balanceAt(future.id, '2027-01-01')).toBe(5000);
    });

    it('trims the name and keeps the institution', async () => {
      const account = await open(
        opening({ name: '  Fineco  ', institution: 'Fineco Bank' }),
      );

      expect(account.name).toBe('Fineco');
      expect(account.institution).toBe('Fineco Bank');
    });

    it('answers 409 ACCOUNT_NAME_TAKEN to a name another account has, ignoring case and spaces', async () => {
      await open(opening({ name: 'fineco' }));

      const res = await request(ledger.server)
        .post(ACCOUNTS)
        .send(opening({ name: ' Fineco ' }))
        .expect(409);

      expect(res.body).toMatchObject({
        statusCode: 409,
        error: 'ACCOUNT_NAME_TAKEN',
        message: 'name: an account with this name already exists',
      });
      expect(await ledger.db.account.count()).toBe(1);
      expect(await ledger.db.transaction.count()).toBe(1);
    });

    it.each([
      ['a name of only spaces', { name: '   ' }, /^name: /],
      ['a name over 100 characters', { name: 'x'.repeat(101) }, /^name: /],
      ['an unknown type', { type: 'BANK' }, /^type: /],
      ['no isOnBudget', { isOnBudget: undefined }, /^isOnBudget: /],
      [
        'an amount in euros',
        { startingBalance: { amount: 12.5, date: '2026-03-01' } },
        /^startingBalance\.amount: /,
      ],
      [
        'an amount past Int',
        { startingBalance: { amount: 2_147_483_648, date: '2026-03-01' } },
        /^startingBalance\.amount: /,
      ],
      [
        'a day the calendar does not have',
        { startingBalance: { amount: 0, date: '2026-02-30' } },
        /^startingBalance\.date: /,
      ],
      [
        'no starting balance',
        { startingBalance: undefined },
        /^startingBalance: /,
      ],
      [
        'a date of year 0, which the database does not have',
        { startingBalance: { amount: 0, date: '0000-01-01' } },
        /^startingBalance\.date: must be a date of year 1 or later$/,
      ],
      [
        'an institution over 100 characters',
        { institution: 'x'.repeat(101) },
        /^institution: /,
      ],
      // PostgreSQL text holds no NUL character: refused as a field, not a 500.
      [
        'a NUL character in the name',
        { name: 'Fine\u0000co' },
        /^name: must not contain a NUL character$/,
      ],
      [
        'a NUL character in the institution',
        { institution: 'Fineco\u0000' },
        /^institution: must not contain a NUL character$/,
      ],
    ])('answers 400 naming the field to %s', async (_, overrides, message) => {
      const res = await request(ledger.server)
        .post(ACCOUNTS)
        .send(opening(overrides))
        .expect(400);

      expect((res.body as { message: string }).message).toMatch(message);
      expect(await ledger.db.account.count()).toBe(0);
    });
  });

  describe('Reading accounts', () => {
    it('BAL-10: the current balance leaves out a future-dated transaction', async () => {
      // Today is 2026-11-09 in the user's time zone.
      const checking = await open(
        opening({
          name: 'Checking',
          startingBalance: { amount: 100000, date: '2026-11-01' },
        }),
      );
      await writeTransaction(ledger, {
        accountId: checking.id,
        date: '2026-11-15',
        amount: -10000,
      });

      const detail = await request(ledger.server)
        .get(`${ACCOUNTS}/${checking.id}`)
        .expect(200);
      expect((detail.body as AccountBody).balance).toBe(100000);
      expect(await balanceAt(checking.id)).toBe(100000);
      expect(await balanceAt(checking.id, '2026-11-15')).toBe(90000);
    });

    it("takes today in the user's time zone, not the server's (D-30)", async () => {
      // 23:30 UTC on 9 November: already the 10th in Rome, still the 9th in
      // New York, where the tests run.
      ledger.clock.set(new Date('2026-11-09T23:30:00.000Z'));
      const checking = await open(
        opening({ startingBalance: { amount: 100000, date: '2026-11-01' } }),
      );
      await writeTransaction(ledger, {
        accountId: checking.id,
        date: '2026-11-10',
        amount: -10000,
      });

      const res = await request(ledger.server)
        .get(`${ACCOUNTS}/${checking.id}`)
        .expect(200);
      expect((res.body as AccountBody).balance).toBe(90000);
      const today = await request(ledger.server)
        .get(`${ACCOUNTS}/${checking.id}/balance`)
        .expect(200);
      expect((today.body as { date: string }).date).toBe('2026-11-10');
    });

    it('lists every account of the user by name, each with its current balance', async () => {
      const savings = await open(
        opening({
          name: 'savings',
          type: 'SAVINGS',
          startingBalance: { amount: 50000, date: '2026-01-01' },
        }),
      );
      const checking = await open(
        opening({
          name: 'Checking',
          startingBalance: { amount: 100000, date: '2026-11-01' },
        }),
      );
      const empty = await open(
        opening({
          name: 'Brokerage',
          type: 'INVESTMENT',
          isOnBudget: false,
          startingBalance: { amount: 0, date: '2026-11-01' },
        }),
      );
      await writeTransaction(ledger, {
        accountId: checking.id,
        date: '2026-11-05',
        amount: -2500,
      });
      await writeTransaction(ledger, {
        accountId: checking.id,
        date: '2026-12-01',
        amount: -9999,
      });

      const res = await request(ledger.server).get(ACCOUNTS).expect(200);
      const list = res.body as AccountBody[];

      expect(list.map((a) => a.name)).toEqual([
        'Brokerage',
        'Checking',
        'savings',
      ]);
      expect(list.map((a) => a.balance)).toEqual([0, 97500, 50000]);
      expect(list[1]).toEqual({ ...checking, balance: 97500 });
      expect(list[0].id).toBe(empty.id);
      expect(list[2].id).toBe(savings.id);
    });

    it('lists a closed account too, with its closing date', async () => {
      const old = await open(opening({ name: 'Old savings' }));
      await ledger.db.account.update({
        where: { id: old.id },
        data: { closedAt: new Date('2026-11-01T00:00:00.000Z') },
      });

      const res = await request(ledger.server).get(ACCOUNTS).expect(200);
      expect((res.body as AccountBody[])[0].closedAt).toBe('2026-11-01');
    });

    it('before the seed creates the fixed user, the list is empty and an account does not exist', async () => {
      await resetDatabase(ledger.db);

      const list = await request(ledger.server).get(ACCOUNTS).expect(200);
      expect(list.body).toEqual([]);
      for (const route of ['', '/balance']) {
        const one = await request(ledger.server)
          .get(`${ACCOUNTS}/${MISSING_ID}${route}`)
          .expect(404);
        expect(one.body).toMatchObject({ error: 'ACCOUNT_NOT_FOUND' });
      }
    });

    it('answers an empty list to a user with no account', async () => {
      const res = await request(ledger.server).get(ACCOUNTS).expect(200);
      expect(res.body).toEqual([]);
    });

    it('answers 404 ACCOUNT_NOT_FOUND to an account that does not exist', async () => {
      const res = await request(ledger.server)
        .get(`${ACCOUNTS}/00000000-0000-4000-8000-000000000000`)
        .expect(404);
      expect(res.body).toMatchObject({ error: 'ACCOUNT_NOT_FOUND' });
    });
  });

  describe('Editing an account', () => {
    const patch = (id: string, body: Record<string, unknown>) =>
      request(ledger.server).patch(`${ACCOUNTS}/${id}`).send(body);

    it('BAL-13: on-budget is fixed at creation', async () => {
      const deposit = await open(opening({ name: 'Deposit', type: 'SAVINGS' }));

      const res = await patch(deposit.id, { isOnBudget: false }).expect(400);

      expect(res.body).toMatchObject({
        statusCode: 400,
        error: 'Bad Request',
        message:
          'isOnBudget: cannot be changed after the account is created (D-64)',
      });
      const stored = await ledger.db.account.findUniqueOrThrow({
        where: { id: deposit.id },
      });
      expect(stored.isOnBudget).toBe(true);
    });

    it('changes the name, the type and the institution, and keeps the rest', async () => {
      const fineco = await open(opening({ institution: 'Fineco Bank' }));

      const res = await patch(fineco.id, {
        name: ' Fineco savings ',
        type: 'SAVINGS',
        institution: null,
      }).expect(200);

      expect(res.body).toEqual({
        ...fineco,
        name: 'Fineco savings',
        type: 'SAVINGS',
        institution: null,
        updatedAt: expect.any(String) as string,
      });
      const stored = await ledger.db.account.findUniqueOrThrow({
        where: { id: fineco.id },
      });
      expect(stored.nameKey).toBe('fineco savings');
    });

    it('changes only the case of its own name', async () => {
      const fineco = await open(opening({ name: 'fineco' }));

      const res = await patch(fineco.id, { name: 'Fineco' }).expect(200);
      expect((res.body as AccountBody).name).toBe('Fineco');
    });

    it('answers 409 ACCOUNT_NAME_TAKEN to the name of another account', async () => {
      await open(opening({ name: 'Checking' }));
      const fineco = await open(opening());

      const res = await patch(fineco.id, { name: 'CHECKING' }).expect(409);
      expect(res.body).toMatchObject({ error: 'ACCOUNT_NAME_TAKEN' });
      const stored = await ledger.db.account.findUniqueOrThrow({
        where: { id: fineco.id },
      });
      expect(stored.name).toBe('Fineco');
    });

    it('renames a closed account, which moves no balance (D-115)', async () => {
      const old = await open(opening({ name: 'Old savings' }));
      await ledger.db.account.update({
        where: { id: old.id },
        data: { closedAt: new Date('2026-11-01T00:00:00.000Z') },
      });

      const res = await patch(old.id, { name: 'Old savings (closed)' }).expect(
        200,
      );
      expect(res.body).toMatchObject({
        name: 'Old savings (closed)',
        closedAt: '2026-11-01',
      });
    });

    it('answers 400 naming the field to a NUL character in the name or the institution', async () => {
      const fineco = await open(opening({ institution: 'Fineco Bank' }));

      // PostgreSQL text holds no NUL character: refused as a field, not a 500.
      for (const field of ['name', 'institution']) {
        const res = await patch(fineco.id, { [field]: 'Fine\u0000co' }).expect(
          400,
        );
        expect((res.body as { message: string }).message).toBe(
          `${field}: must not contain a NUL character`,
        );
      }
      const stored = await ledger.db.account.findUniqueOrThrow({
        where: { id: fineco.id },
      });
      expect(stored).toMatchObject({
        name: 'Fineco',
        institution: 'Fineco Bank',
      });
    });

    it('leaves the account as it is with an empty body', async () => {
      const fineco = await open(opening());

      const res = await patch(fineco.id, {}).expect(200);
      // Nothing is written: updatedAt does not move either.
      expect(res.body).toEqual(fineco);
    });

    it('answers 404 ACCOUNT_NOT_FOUND to an account that does not exist', async () => {
      const res = await patch('00000000-0000-4000-8000-000000000000', {
        name: 'X',
      }).expect(404);
      expect(res.body).toMatchObject({ error: 'ACCOUNT_NOT_FOUND' });
    });
  });

  describe('Editing the starting balance', () => {
    const patchStart = (id: string, body: Record<string, unknown>) =>
      request(ledger.server)
        .patch(`${ACCOUNTS}/${id}/starting-balance`)
        .send(body);

    it('D-65: refuses to move it after a transaction of the account', async () => {
      const fineco = await open(opening());
      await writeTransaction(ledger, {
        accountId: fineco.id,
        date: '2026-03-05',
        amount: -80000,
      });

      const res = await patchStart(fineco.id, { date: '2026-03-06' }).expect(
        422,
      );

      expect(res.body).toMatchObject({
        statusCode: 422,
        error: 'STARTING_BALANCE_AFTER_TRANSACTION',
        message:
          'date: the account has a transaction dated 2026-03-05, before 2026-03-06; no transaction may be dated before the starting balance (D-65)',
      });
      const start = await ledger.db.transaction.findFirstOrThrow({
        where: { accountId: fineco.id, kind: 'STARTING_BALANCE' },
      });
      expect(start.date).toEqual(new Date('2026-03-01T00:00:00.000Z'));
    });

    it('D-65: moves it to the date of a transaction, or earlier', async () => {
      const fineco = await open(opening());
      await writeTransaction(ledger, {
        accountId: fineco.id,
        date: '2026-03-05',
        amount: -80000,
      });

      const same = await patchStart(fineco.id, { date: '2026-03-05' }).expect(
        200,
      );
      expect((same.body as AccountBody).startingBalance).toEqual({
        amount: 100000,
        date: '2026-03-05',
      });

      const earlier = await patchStart(fineco.id, {
        date: '2026-02-01',
        amount: 120000,
      }).expect(200);
      expect(earlier.body).toMatchObject({
        startingBalance: { amount: 120000, date: '2026-02-01' },
        balance: 40000,
      });
      expect(await balanceAt(fineco.id, '2026-02-01')).toBe(120000);
      expect(
        await ledger.db.transaction.count({
          where: { accountId: fineco.id, kind: 'STARTING_BALANCE' },
        }),
      ).toBe(1);
    });

    it('writes nothing with an empty body', async () => {
      const fineco = await open(opening());
      const before = await ledger.db.transaction.findFirstOrThrow({
        where: { accountId: fineco.id },
      });

      const res = await patchStart(fineco.id, {}).expect(200);

      expect(res.body).toEqual(fineco);
      expect(
        await ledger.db.transaction.findFirstOrThrow({
          where: { accountId: fineco.id },
        }),
      ).toEqual(before);
    });

    it('changes only the amount, and the balance from its date onwards', async () => {
      const fineco = await open(opening());

      const res = await patchStart(fineco.id, { amount: 90000 }).expect(200);

      expect((res.body as AccountBody).startingBalance).toEqual({
        amount: 90000,
        date: '2026-03-01',
      });
      expect(await balanceAt(fineco.id, '2026-02-28')).toBe(0);
      expect(await balanceAt(fineco.id, '2026-03-01')).toBe(90000);
    });

    it('answers 409 ACCOUNT_CLOSED on a closed account (D-115)', async () => {
      const old = await open(opening({ name: 'Old savings' }));
      await ledger.db.account.update({
        where: { id: old.id },
        data: { closedAt: new Date('2026-11-01T00:00:00.000Z') },
      });

      const res = await patchStart(old.id, { amount: 0 }).expect(409);

      expect(res.body).toMatchObject({
        error: 'ACCOUNT_CLOSED',
        message: 'The account is closed: reopen it first (D-115)',
      });
    });

    it.each([
      ['an amount in euros', { amount: 1.5 }, /^amount: /],
      ['a day the calendar does not have', { date: '2026-02-30' }, /^date: /],
    ])('answers 400 naming the field to %s', async (_, body, message) => {
      const fineco = await open(opening());

      const res = await patchStart(fineco.id, body).expect(400);
      expect((res.body as { message: string }).message).toMatch(message);
    });

    it('answers 404 ACCOUNT_NOT_FOUND to an account that does not exist', async () => {
      const res = await patchStart('00000000-0000-4000-8000-000000000000', {
        amount: 0,
      }).expect(404);
      expect(res.body).toMatchObject({ error: 'ACCOUNT_NOT_FOUND' });
    });
  });

  describe('Setting the balance at a date', () => {
    const preview = (id: string, body: Record<string, unknown>) =>
      request(ledger.server)
        .post(`${ACCOUNTS}/${id}/balance-adjustments/preview`)
        .send(body);
    const confirm = (id: string, body: Record<string, unknown>) =>
      request(ledger.server)
        .post(`${ACCOUNTS}/${id}/balance-adjustments`)
        .send(body);
    const adjustments = (accountId: string) =>
      ledger.db.transaction.findMany({
        where: { accountId, kind: 'ADJUSTMENT' },
      });

    /** "Checking" with a derived balance of 1,234.50 at 2026-10-31. */
    const checkingAt123450 = () =>
      open(
        opening({
          name: 'Checking',
          startingBalance: { amount: 123450, date: '2026-10-01' },
        }),
      );

    it('BAL-2: revaluation of an investment', async () => {
      const etf = await open(
        opening({
          name: 'ETF portfolio',
          type: 'INVESTMENT',
          isOnBudget: false,
          startingBalance: { amount: 1_000_000, date: '2026-10-01' },
        }),
      );
      expect(await balanceAt(etf.id, '2026-10-30')).toBe(1_000_000);

      const res = await confirm(etf.id, {
        balance: 1_035_000,
        date: '2026-10-31',
      }).expect(200);

      expect(res.body).toEqual({
        accountId: etf.id,
        date: '2026-10-31',
        derivedBalance: 1_000_000,
        balance: 1_035_000,
        difference: 35000,
        adjustment: {
          id: expect.any(String) as string,
          kind: 'ADJUSTMENT',
          amount: 35000,
          date: '2026-10-31',
        },
      });
      const rows = await adjustments(etf.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        amount: 35000,
        date: new Date('2026-10-31T00:00:00.000Z'),
        categoryId: null,
        payeeId: null,
      });
      expect(await balanceAt(etf.id, '2026-10-31')).toBe(1_035_000);
      // It counts in the Net Worth and not in income because of its kind
      // (D-25): the analytics side is #95's to test.
    });

    it('an id in upper case names the same account under the lock', async () => {
      // A UUID is case-insensitive, and the route accepts either case.
      const checking = await checkingAt123450();

      await confirm(checking.id.toUpperCase(), {
        balance: 123000,
        date: '2026-10-31',
      }).expect(200);

      expect(await adjustments(checking.id)).toHaveLength(1);
      expect(await balanceAt(checking.id, '2026-10-31')).toBe(123000);
    });

    it('BAL-3: reconciliation with a difference', async () => {
      const checking = await checkingAt123450();
      ledger.clock.set(new Date('2026-11-10T12:00:00.000Z'));

      const shown = await preview(checking.id, {
        balance: 123000,
        date: '2026-10-31',
      }).expect(200);
      expect(shown.body).toEqual({
        accountId: checking.id,
        date: '2026-10-31',
        derivedBalance: 123450,
        balance: 123000,
        difference: -450,
      });
      expect(await adjustments(checking.id)).toHaveLength(0);

      const confirmed = await confirm(checking.id, {
        balance: 123000,
        date: '2026-10-31',
      }).expect(200);
      expect(confirmed.body).toMatchObject({
        difference: -450,
        adjustment: { amount: -450, date: '2026-10-31' },
      });
      const rows = await adjustments(checking.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        amount: -450,
        date: new Date('2026-10-31T00:00:00.000Z'),
        categoryId: null,
      });
      expect(await balanceAt(checking.id, '2026-10-31')).toBe(123000);
    });

    it('BAL-4: reconciliation without a difference writes nothing', async () => {
      const checking = await checkingAt123450();
      await writeTransaction(ledger, {
        accountId: checking.id,
        date: '2026-10-20',
        amount: -450,
      });
      const before = await ledger.db.transaction.count();

      const shown = await preview(checking.id, {
        balance: 123000,
        date: '2026-10-31',
      }).expect(200);
      expect((shown.body as { difference: number }).difference).toBe(0);

      const confirmed = await confirm(checking.id, {
        balance: 123000,
        date: '2026-10-31',
      }).expect(200);
      expect(confirmed.body).toEqual({
        accountId: checking.id,
        date: '2026-10-31',
        derivedBalance: 123000,
        balance: 123000,
        difference: 0,
        adjustment: null,
      });
      expect(await ledger.db.transaction.count()).toBe(before);
    });

    it("sets the balance today in the user's time zone when no date is given", async () => {
      const checking = await checkingAt123450();

      const res = await confirm(checking.id, { balance: 100000 }).expect(200);

      expect(res.body).toMatchObject({
        date: '2026-11-09',
        difference: -23450,
        adjustment: { date: '2026-11-09' },
      });
    });

    it('sets the balance at a future date, which the current balance leaves out (D-66)', async () => {
      const checking = await checkingAt123450();

      await confirm(checking.id, {
        balance: 100000,
        date: '2026-12-31',
      }).expect(200);

      expect(await balanceAt(checking.id)).toBe(123450);
      expect(await balanceAt(checking.id, '2026-12-31')).toBe(100000);
    });

    it('answers 422 DATE_BEFORE_STARTING_BALANCE to a date before the starting balance, preview included (D-65)', async () => {
      const checking = await checkingAt123450();
      const body = { balance: 0, date: '2026-09-30' };

      for (const call of [preview, confirm]) {
        const res = await call(checking.id, body).expect(422);
        expect(res.body).toMatchObject({
          error: 'DATE_BEFORE_STARTING_BALANCE',
          message:
            'date: 2026-09-30 is before the starting balance of 2026-10-01 (D-65)',
        });
      }
      expect(await adjustments(checking.id)).toHaveLength(0);
    });

    it('previews on a closed account, and answers 409 ACCOUNT_CLOSED to the confirmation (D-115)', async () => {
      const checking = await checkingAt123450();
      await ledger.db.account.update({
        where: { id: checking.id },
        data: { closedAt: new Date('2026-11-01T00:00:00.000Z') },
      });
      const body = { balance: 123000, date: '2026-10-31' };

      await preview(checking.id, body).expect(200);
      const res = await confirm(checking.id, body).expect(409);
      expect(res.body).toMatchObject({ error: 'ACCOUNT_CLOSED' });
      expect(await adjustments(checking.id)).toHaveLength(0);
    });

    it('answers 422 ADJUSTMENT_OUT_OF_RANGE to a difference past the amount of a transaction', async () => {
      const checking = await checkingAt123450();
      const body = { balance: 3_000_000_000, date: '2026-10-31' };

      for (const call of [preview, confirm]) {
        const res = await call(checking.id, body).expect(422);
        expect(res.body).toMatchObject({ error: 'ADJUSTMENT_OUT_OF_RANGE' });
      }
      expect(await adjustments(checking.id)).toHaveLength(0);
    });

    it.each([
      ['no balance', { date: '2026-10-31' }, /^balance: /],
      ['a balance in euros', { balance: 1230.5 }, /^balance: /],
      [
        'a date that is not a calendar date',
        { balance: 0, date: '31/10/2026' },
        /^date: /,
      ],
    ])('answers 400 naming the field to %s', async (_, body, message) => {
      const checking = await checkingAt123450();

      for (const call of [preview, confirm]) {
        const res = await call(checking.id, body).expect(400);
        expect((res.body as { message: string }).message).toMatch(message);
      }
    });

    it('answers 404 ACCOUNT_NOT_FOUND to an account that does not exist', async () => {
      const id = '00000000-0000-4000-8000-000000000000';
      for (const call of [preview, confirm]) {
        const res = await call(id, { balance: 0 }).expect(404);
        expect(res.body).toMatchObject({ error: 'ACCOUNT_NOT_FOUND' });
      }
    });
  });

  describe('Balance history', () => {
    const history = (id: string, query: Record<string, string> = {}) =>
      request(ledger.server)
        .get(`${ACCOUNTS}/${id}/balance-history`)
        .query(query);

    /** "Fineco" at the end of BAL-1, with a payment dated after today. */
    const finecoOfBal1 = async () => {
      const fineco = await open(opening());
      for (const [date, amount] of [
        ['2026-03-05', -80000],
        ['2026-03-27', 200000],
        ['2026-03-27', -1000],
        ['2026-12-01', -5000],
      ] as const) {
        await writeTransaction(ledger, { accountId: fineco.id, date, amount });
      }
      return fineco;
    };

    it('BAL-1: the history is the balance at each date the account moved', async () => {
      const fineco = await finecoOfBal1();

      const res = await history(fineco.id, { to: '2026-03-31' }).expect(200);

      expect(res.body).toEqual({
        accountId: fineco.id,
        from: '2026-03-01',
        to: '2026-03-31',
        points: [
          { date: '2026-03-01', balance: 100000 },
          { date: '2026-03-05', balance: 20000 },
          { date: '2026-03-27', balance: 219000 },
        ],
      });
    });

    it('runs from the starting balance to today by default, leaving out later transactions (D-66)', async () => {
      const fineco = await finecoOfBal1();

      const res = await history(fineco.id).expect(200);

      expect(res.body).toMatchObject({ from: '2026-03-01', to: '2026-11-09' });
      expect((res.body as { points: unknown[] }).points).toHaveLength(3);
    });

    it('starts at the balance at `from`, and reaches a future `to`', async () => {
      const fineco = await finecoOfBal1();

      const res = await history(fineco.id, {
        from: '2026-03-10',
        to: '2026-12-31',
      }).expect(200);

      expect((res.body as { points: unknown[] }).points).toEqual([
        { date: '2026-03-10', balance: 20000 },
        { date: '2026-03-27', balance: 219000 },
        { date: '2026-12-01', balance: 214000 },
      ]);
    });

    it('is 0 before the starting balance, at a date and in the history (balances.md § Edge cases)', async () => {
      const fineco = await finecoOfBal1();

      expect(await balanceAt(fineco.id, '2026-02-28')).toBe(0);
      const res = await history(fineco.id, {
        from: '2026-02-01',
        to: '2026-03-04',
      }).expect(200);
      expect((res.body as { points: unknown[] }).points).toEqual([
        { date: '2026-02-01', balance: 0 },
        { date: '2026-03-01', balance: 100000 },
      ]);
    });

    it('starts at today when the starting balance is dated after it', async () => {
      const future = await open(
        opening({ startingBalance: { amount: 5000, date: '2027-01-01' } }),
      );

      const res = await history(future.id).expect(200);

      expect(res.body).toEqual({
        accountId: future.id,
        from: '2026-11-09',
        to: '2026-11-09',
        points: [{ date: '2026-11-09', balance: 0 }],
      });
    });

    it('answers 400 to a `to` before `from`, and to a date that is not one', async () => {
      const fineco = await open(opening());

      const crossed = await history(fineco.id, {
        from: '2026-03-10',
        to: '2026-03-09',
      }).expect(400);
      expect((crossed.body as { message: string }).message).toBe(
        'to: must not be before from',
      );
      const future = await history(fineco.id, { from: '2026-12-01' }).expect(
        400,
      );
      expect((future.body as { message: string }).message).toBe(
        'to: must not be before from; without to, it is today, 2026-11-09',
      );
      const year0 = await history(fineco.id, { from: '0000-01-01' }).expect(
        400,
      );
      expect((year0.body as { message: string }).message).toMatch(/^from: /);
      const wrong = await history(fineco.id, { from: '2026-3-1' }).expect(400);
      expect((wrong.body as { message: string }).message).toMatch(/^from: /);
    });

    it('answers 404 ACCOUNT_NOT_FOUND to an account that does not exist', async () => {
      const res = await history('00000000-0000-4000-8000-000000000000').expect(
        404,
      );
      expect(res.body).toMatchObject({ error: 'ACCOUNT_NOT_FOUND' });
    });
  });

  describe('Balance at a date', () => {
    it('BAL-1: a back-dated import changes the past balance', async () => {
      const fineco = await open(opening());
      // Imported on 2026-10-10: the import is #93, so the rows are written here.
      ledger.clock.set(new Date('2026-10-10T12:00:00.000Z'));
      await writeTransaction(ledger, {
        accountId: fineco.id,
        date: '2026-03-05',
        amount: -80000,
      });
      await writeTransaction(ledger, {
        accountId: fineco.id,
        date: '2026-03-27',
        amount: 200000,
      });

      expect(await balanceAt(fineco.id, '2026-03-04')).toBe(100000);
      expect(await balanceAt(fineco.id, '2026-03-05')).toBe(20000);
      expect(await balanceAt(fineco.id, '2026-03-31')).toBe(220000);
    });

    it('DM-3: amounts are exact integers of cents', async () => {
      const account = await open(
        opening({ startingBalance: { amount: 10, date: '2026-11-01' } }),
      );
      for (const amount of [20, -30]) {
        await request(ledger.server)
          .post('/api/v1/transactions')
          .send({ accountId: account.id, date: '2026-11-01', amount })
          .expect(201);
      }

      expect(account.startingBalance.amount).toBe(10);
      const found = await request(ledger.server)
        .post('/api/v1/transactions/search')
        .send({ accountIds: [account.id], kinds: ['REGULAR'] })
        .expect(200);
      expect(
        (found.body as { items: { amount: number }[] }).items
          .map((item) => item.amount)
          .toSorted((a, b) => a - b),
      ).toEqual([-30, 20]);
      expect(await balanceAt(account.id, '2026-11-01')).toBe(0);
    });

    it('sums past the bounds of Int, which a balance can pass', async () => {
      const house = await open(
        opening({
          name: 'House',
          type: 'PROPERTY',
          isOnBudget: false,
          startingBalance: { amount: 2_000_000_000, date: '2026-01-01' },
        }),
      );
      await writeTransaction(ledger, {
        accountId: house.id,
        date: '2026-06-01',
        amount: 2_000_000_000,
        kind: 'ADJUSTMENT',
      });

      expect(await balanceAt(house.id, '2026-06-01')).toBe(4_000_000_000);
    });

    it('answers the date it was asked for, and today when none is given', async () => {
      const fineco = await open(opening());

      const at = await request(ledger.server)
        .get(`${ACCOUNTS}/${fineco.id}/balance`)
        .query({ date: '2026-03-01' })
        .expect(200);
      expect(at.body).toEqual({
        accountId: fineco.id,
        date: '2026-03-01',
        balance: 100000,
      });

      const today = await request(ledger.server)
        .get(`${ACCOUNTS}/${fineco.id}/balance`)
        .expect(200);
      expect(today.body).toEqual({
        accountId: fineco.id,
        date: '2026-11-09',
        balance: 100000,
      });
    });

    it('answers 400 to a date that is not a calendar date', async () => {
      const fineco = await open(opening());

      const res = await request(ledger.server)
        .get(`${ACCOUNTS}/${fineco.id}/balance`)
        .query({ date: '2026-02-30' })
        .expect(400);
      expect((res.body as { message: string }).message).toMatch(/^date: /);
    });

    it('answers 404 ACCOUNT_NOT_FOUND to an account that does not exist', async () => {
      const res = await request(ledger.server)
        .get(`${ACCOUNTS}/00000000-0000-4000-8000-000000000000/balance`)
        .expect(404);
      expect(res.body).toMatchObject({
        error: 'ACCOUNT_NOT_FOUND',
        message: 'Account not found',
      });
    });

    it('answers 400 to an id that is not a UUID', async () => {
      await request(ledger.server)
        .get(`${ACCOUNTS}/not-a-uuid/balance`)
        .expect(400);
    });
  });
});
