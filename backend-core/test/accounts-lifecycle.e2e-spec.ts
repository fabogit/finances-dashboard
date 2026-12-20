import { Logger } from '@nestjs/common';
import request from 'supertest';
import {
  createLedgerApp,
  LedgerApp,
  resetWithFixedUser,
} from './support/ledger.js';
import { moveGoal, writeGoal } from './support/lifecycle.js';
import {
  ACCOUNTS,
  ErrorBody,
  MISSING_ID,
  openAccount,
  TRANSACTIONS,
} from './support/transactions.js';

/*
 * Closing, reopening and deleting an account (#134, balances.md § Closing
 * and deleting an account), through the API on the real application, with
 * "today" fixed by the clock.
 */
describe('Account lifecycle (E2E)', () => {
  let ledger: LedgerApp;

  /** The number of transactions of the account, read at the data level. */
  const transactionsOf = (accountId: string): Promise<number> =>
    ledger.db.transaction.count({ where: { accountId } });

  beforeAll(async () => {
    ledger = await createLedgerApp(new Date('2026-11-01T12:00:00.000Z'));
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

  describe('DELETE /accounts/:id', () => {
    it('BAL-12: an account with no transaction but its starting balance of 0 is deleted with it', async () => {
      const spare = await openAccount(ledger, { name: 'Spare' });

      await request(ledger.server).delete(`${ACCOUNTS}/${spare}`).expect(204);

      await request(ledger.server).get(`${ACCOUNTS}/${spare}`).expect(404);
      expect(await transactionsOf(spare)).toBe(0);
    });

    it('BAL-12: an account with transactions is not deleted: it is closed, or deleted by force', async () => {
      const card = await openAccount(ledger, { name: 'Old card' });
      await request(ledger.server)
        .post(TRANSACTIONS)
        .send({ accountId: card, date: '2026-06-01', amount: -2500 })
        .expect(201);

      const res = await request(ledger.server)
        .delete(`${ACCOUNTS}/${card}`)
        .expect(409);

      expect((res.body as ErrorBody).error).toBe('ACCOUNT_HAS_TRANSACTIONS');
      expect(await transactionsOf(card)).toBe(2);
    });

    it('an account whose only transaction is a starting balance other than 0 is not deleted, as in Actual Budget', async () => {
      const deposit = await openAccount(ledger, {
        name: 'Deposit',
        amount: 50000,
      });

      const res = await request(ledger.server)
        .delete(`${ACCOUNTS}/${deposit}`)
        .expect(409);

      expect((res.body as ErrorBody).error).toBe('ACCOUNT_HAS_TRANSACTIONS');
      await request(ledger.server).get(`${ACCOUNTS}/${deposit}`).expect(200);
    });

    it('answers 404 for an account that does not exist', async () => {
      const res = await request(ledger.server)
        .delete(`${ACCOUNTS}/${MISSING_ID}`)
        .expect(404);
      expect((res.body as ErrorBody).error).toBe('ACCOUNT_NOT_FOUND');
    });

    it('answers 400 for an id that is not a uuid', async () => {
      await request(ledger.server).delete(`${ACCOUNTS}/not-an-id`).expect(400);
    });
  });

  describe('an account a savings goal uses (D-106)', () => {
    it('GOL-8: an account with a goal cannot be deleted', async () => {
      const holidays = await openAccount(ledger, { name: 'Holidays' });
      const deposit = await openAccount(ledger, { name: 'Deposit' });
      const goal = await writeGoal(ledger, {
        name: 'Holidays 2027',
        accountId: holidays,
      });

      const refused = await request(ledger.server)
        .delete(`${ACCOUNTS}/${holidays}`)
        .expect(409);
      expect((refused.body as ErrorBody).error).toBe('ACCOUNT_HAS_GOAL');
      expect((refused.body as ErrorBody).message).toContain('"Holidays 2027"');
      await request(ledger.server).get(`${ACCOUNTS}/${holidays}`).expect(200);

      await moveGoal(ledger, goal, deposit);
      await request(ledger.server)
        .delete(`${ACCOUNTS}/${holidays}`)
        .expect(204);
      // The goal's progress is the balance of "Deposit": the goals module (#94).
      const moved = await ledger.db.savingsGoal.findUniqueOrThrow({
        where: { id: goal },
      });
      expect(moved.accountId).toBe(deposit);
    });

    it('an archived goal stops the deletion too, and every goal of the account is named, by name', async () => {
      const fund = await openAccount(ledger, { name: 'Holiday fund' });
      await writeGoal(ledger, {
        name: 'Holidays',
        accountId: fund,
        status: 'ARCHIVED',
      });
      await writeGoal(ledger, { name: 'Beach 2028', accountId: fund });

      const res = await request(ledger.server)
        .delete(`${ACCOUNTS}/${fund}`)
        .expect(409);

      const { error, message } = res.body as ErrorBody;
      expect(error).toBe('ACCOUNT_HAS_GOAL');
      expect(message).toMatch(/"Beach 2028".*"Holidays"/);
    });
  });
});
