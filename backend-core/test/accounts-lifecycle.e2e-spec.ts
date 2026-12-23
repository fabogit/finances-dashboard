import { Logger } from '@nestjs/common';
import request from 'supertest';
import { FIXTURE_TODAY } from '../src/seed/constants.js';
import { run } from '../src/seed/main.js';
import { resetDatabase } from './support/database.js';
import {
  createLedgerApp,
  FIXED_USER_ID,
  LedgerApp,
  resetWithFixedUser,
} from './support/ledger.js';
import { moveGoal, writeGoal } from './support/lifecycle.js';
import {
  ACCOUNTS,
  balanceAt,
  createCategory,
  ErrorBody,
  openAccount,
  TRANSACTIONS,
  TransactionBody,
  TransferBody,
  TRANSFERS,
} from './support/transactions.js';
import { MISSING_ID } from './support/ids.js';

/** Today in the examples: 2026-11-01, in the user's time zone (Europe/Rome). */
const NOW = new Date('2026-11-01T12:00:00.000Z');

/** An account as the API answers it, the fields these tests read. */
interface AccountBody {
  id: string;
  closedAt: string | null;
  balance: number;
}

/** What a forced deletion answers, and its preview (balances.md § API). */
interface ForcedDeletionBody {
  transactions: number;
  counterparts: number;
  counterpartAccountIds: string[];
}

/** What closing an account answers. */
interface ClosureBody {
  account: AccountBody;
  closingTransfer: TransferBody | null;
}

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
    ledger = await createLedgerApp(NOW);
  });

  beforeEach(async () => {
    await resetWithFixedUser(ledger.db);
    ledger.clock.set(NOW);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await ledger.app.close();
    await ledger.db.$disconnect();
  });

  /** Closes an account, expecting `status`; answers the body. */
  const close = async (
    id: string,
    body: { transferAccountId?: string; categoryId?: string },
    status = 200,
  ) =>
    (
      await request(ledger.server)
        .post(`${ACCOUNTS}/${id}/close`)
        .send(body)
        .expect(status)
    ).body as unknown;

  /** The error code and message of a refused request. */
  const refusal = (body: unknown) => body as ErrorBody;

  describe('POST /accounts/:id/close', () => {
    it('BAL-9: closing an account with a balance moves it by a transfer dated today', async () => {
      const oldSavings = await openAccount(ledger, {
        name: 'Old savings',
        amount: 30000,
      });
      const checking = await openAccount(ledger, {
        name: 'Checking',
        amount: 100000,
      });
      const before = [
        await balanceAt(ledger, oldSavings, '2026-10-31'),
        await balanceAt(ledger, checking, '2026-10-31'),
      ];

      const { account, closingTransfer } = (await close(oldSavings, {
        transferAccountId: checking,
      })) as ClosureBody;

      expect(closingTransfer).toMatchObject({
        from: {
          accountId: oldSavings,
          kind: 'TRANSFER',
          date: '2026-11-01',
          amount: -30000,
          notes: 'Closing account',
          categoryId: null,
          payeeId: null,
          transferAccountId: checking,
        },
        to: {
          accountId: checking,
          kind: 'TRANSFER',
          date: '2026-11-01',
          amount: 30000,
          notes: 'Closing account',
          categoryId: null,
          payeeId: null,
          transferAccountId: oldSavings,
        },
      });
      expect(account).toMatchObject({
        id: oldSavings,
        closedAt: '2026-11-01',
        balance: 0,
      });
      // The past balances, and so the past Net Worth, are unchanged.
      expect([
        await balanceAt(ledger, oldSavings, '2026-10-31'),
        await balanceAt(ledger, checking, '2026-10-31'),
      ]).toEqual(before);
      expect(await balanceAt(ledger, checking, '2026-11-01')).toBe(130000);
    });

    it("BAL-9: today is the date in the user's time zone, not the server's", async () => {
      // 02:00 UTC: 31 October in New York (the process), 1 November in Rome (the user).
      ledger.clock.set(new Date('2026-11-01T02:00:00.000Z'));
      const oldSavings = await openAccount(ledger, {
        name: 'Old savings',
        amount: 30000,
      });
      const checking = await openAccount(ledger, { name: 'Checking' });

      const { account, closingTransfer } = (await close(oldSavings, {
        transferAccountId: checking,
      })) as ClosureBody;

      expect(closingTransfer?.from.date).toBe('2026-11-01');
      expect(account.closedAt).toBe('2026-11-01');
    });

    it('BAL-9: a negative balance is moved too, the positive side on the account being closed', async () => {
      const card = await openAccount(ledger, {
        name: 'Old card',
        type: 'CREDIT_CARD',
        amount: -12000,
      });
      const checking = await openAccount(ledger, {
        name: 'Checking',
        amount: 100000,
      });

      const { account, closingTransfer } = (await close(card, {
        transferAccountId: checking,
      })) as ClosureBody;

      expect(closingTransfer).toMatchObject({
        from: { accountId: checking, amount: -12000 },
        to: { accountId: card, amount: 12000 },
      });
      expect(account.balance).toBe(0);
      expect(await balanceAt(ledger, checking, '2026-11-01')).toBe(88000);
    });

    it('BAL-15: closing an account into an off-budget account, with a category on the on-budget side', async () => {
      const oldChecking = await openAccount(ledger, {
        name: 'Old checking',
        amount: 30000,
      });
      const brokerage = await openAccount(ledger, {
        name: 'Brokerage',
        type: 'INVESTMENT',
        isOnBudget: false,
      });
      const { categoryId } = await createCategory(
        ledger,
        'Savings',
        'Investments',
      );

      const { closingTransfer } = (await close(oldChecking, {
        transferAccountId: brokerage,
        categoryId,
      })) as ClosureBody;

      expect(closingTransfer).toMatchObject({
        from: { accountId: oldChecking, amount: -30000, categoryId },
        to: { accountId: brokerage, amount: 30000, categoryId: null },
      });
      // "November's spending includes 300.00": analytics (#95) reads this category.
    });

    it('closing an on-budget account into an off-budget account needs a category, as in Actual Budget', async () => {
      const oldChecking = await openAccount(ledger, {
        name: 'Old checking',
        amount: 30000,
      });
      const brokerage = await openAccount(ledger, {
        name: 'Brokerage',
        type: 'INVESTMENT',
        isOnBudget: false,
      });

      const body = await close(
        oldChecking,
        { transferAccountId: brokerage },
        422,
      );

      expect(refusal(body).error).toBe('CATEGORY_REQUIRED');
      expect(refusal(body).message).toMatch(/^categoryId:/);
      expect(await transactionsOf(oldChecking)).toBe(1);
      expect(await transactionsOf(brokerage)).toBe(1);
      const res = await request(ledger.server)
        .get(`${ACCOUNTS}/${oldChecking}`)
        .expect(200);
      expect((res.body as AccountBody).closedAt).toBeNull();
    });

    it('closing an off-budget account into an on-budget account needs no category', async () => {
      const brokerage = await openAccount(ledger, {
        name: 'Brokerage',
        type: 'INVESTMENT',
        isOnBudget: false,
        amount: 30000,
      });
      const checking = await openAccount(ledger, { name: 'Checking' });

      const { closingTransfer } = (await close(brokerage, {
        transferAccountId: checking,
      })) as ClosureBody;

      expect(closingTransfer).toMatchObject({
        from: { accountId: brokerage, amount: -30000, categoryId: null },
        to: { accountId: checking, amount: 30000, categoryId: null },
      });
    });

    it('a category on a closing transfer that does not cross the boundary is refused, and nothing is written', async () => {
      const oldChecking = await openAccount(ledger, {
        name: 'Old checking',
        amount: 30000,
      });
      const checking = await openAccount(ledger, { name: 'Checking' });
      const { categoryId } = await createCategory(ledger, 'Savings', 'Other');

      const body = await close(
        oldChecking,
        { transferAccountId: checking, categoryId },
        422,
      );

      expect(refusal(body).error).toBe('CATEGORY_NOT_ALLOWED');
      expect(await transactionsOf(oldChecking)).toBe(1);
      const res = await request(ledger.server)
        .get(`${ACCOUNTS}/${oldChecking}`)
        .expect(200);
      expect((res.body as AccountBody).closedAt).toBeNull();
    });

    it('D-114: the closing transfer into an account that opens after today is rejected', async () => {
      const oldSavings = await openAccount(ledger, {
        name: 'Old savings',
        amount: 30000,
      });
      const newBank = await openAccount(ledger, {
        name: 'New bank',
        date: '2026-12-01',
      });

      const body = refusal(
        await close(oldSavings, { transferAccountId: newBank }, 422),
      );

      expect(body.error).toBe('COUNTERPART_BEFORE_STARTING_BALANCE');
      expect(body.message).toContain('New bank');
      expect(body.message).toContain('2026-12-01');
      expect(await transactionsOf(oldSavings)).toBe(1);
    });

    it('an account with a transaction dated after today is not closed until it is moved or deleted', async () => {
      const oldSavings = await openAccount(ledger, {
        name: 'Old savings',
        amount: 30000,
      });
      const checking = await openAccount(ledger, { name: 'Checking' });
      await request(ledger.server)
        .post(TRANSACTIONS)
        .send({ accountId: oldSavings, date: '2026-11-15', amount: -5000 })
        .expect(201);

      const body = refusal(
        await close(oldSavings, { transferAccountId: checking }, 409),
      );

      expect(body.error).toBe('ACCOUNT_HAS_FUTURE_TRANSACTIONS');
      expect(await transactionsOf(checking)).toBe(1);
    });

    it('an account whose starting balance is dated after today is not closed either', async () => {
      const later = await openAccount(ledger, {
        name: 'Later',
        amount: 30000,
        date: '2026-12-01',
      });
      const checking = await openAccount(ledger, { name: 'Checking' });

      const body = refusal(
        await close(later, { transferAccountId: checking }, 409),
      );

      expect(body.error).toBe('ACCOUNT_HAS_FUTURE_TRANSACTIONS');
    });

    it('a balance of 0 is closed with no transfer, the account and category given checked but not used', async () => {
      const oldSavings = await openAccount(ledger, {
        name: 'Old savings',
        amount: 5000,
      });
      const checking = await openAccount(ledger, { name: 'Checking' });
      const { categoryId } = await createCategory(ledger, 'Savings', 'Other');
      await request(ledger.server)
        .post(TRANSACTIONS)
        .send({ accountId: oldSavings, date: '2026-10-10', amount: -5000 })
        .expect(201);

      const { account, closingTransfer } = (await close(oldSavings, {
        transferAccountId: checking,
        categoryId,
      })) as ClosureBody;

      expect(closingTransfer).toBeNull();
      expect(account).toMatchObject({ closedAt: '2026-11-01', balance: 0 });
      expect(await transactionsOf(checking)).toBe(1);
    });

    it('an account with no transaction but its starting balance can be closed too', async () => {
      const spare = await openAccount(ledger, { name: 'Spare' });

      const { account, closingTransfer } = (await close(
        spare,
        {},
      )) as ClosureBody;

      expect(closingTransfer).toBeNull();
      expect(account.closedAt).toBe('2026-11-01');
    });

    it('a closed account is not closed again', async () => {
      const spare = await openAccount(ledger, { name: 'Spare' });
      await close(spare, {});

      expect(refusal(await close(spare, {}, 409)).error).toBe('ACCOUNT_CLOSED');
    });

    it('the balance is not moved into a closed account', async () => {
      const oldSavings = await openAccount(ledger, {
        name: 'Old savings',
        amount: 30000,
      });
      const closedCard = await openAccount(ledger, { name: 'Closed card' });
      await close(closedCard, {});

      const body = refusal(
        await close(oldSavings, { transferAccountId: closedCard }, 409),
      );

      expect(body.error).toBe('ACCOUNT_CLOSED');
      expect(body.message).toContain('Closed card');
      expect(await transactionsOf(oldSavings)).toBe(1);
    });

    it('a balance to move needs the account to move it to', async () => {
      const oldSavings = await openAccount(ledger, {
        name: 'Old savings',
        amount: 30000,
      });

      const body = refusal(await close(oldSavings, {}, 422));

      expect(body.error).toBe('TRANSFER_ACCOUNT_REQUIRED');
      expect(body.message).toMatch(/^transferAccountId: /);
    });

    it('the balance is not moved to the account being closed', async () => {
      const oldSavings = await openAccount(ledger, {
        name: 'Old savings',
        amount: 30000,
      });

      const body = refusal(
        await close(oldSavings, { transferAccountId: oldSavings }, 422),
      );

      expect(body.error).toBe('TRANSFER_SAME_ACCOUNT');
    });

    it('answers 422 naming the field for an account or a category the user does not have', async () => {
      const oldSavings = await openAccount(ledger, {
        name: 'Old savings',
        amount: 30000,
      });
      const brokerage = await openAccount(ledger, {
        name: 'Brokerage',
        isOnBudget: false,
      });

      const account = refusal(
        await close(oldSavings, { transferAccountId: MISSING_ID }, 422),
      );
      expect(account.error).toBe('UNKNOWN_ACCOUNT');
      expect(account.message).toMatch(/^transferAccountId: /);

      const category = refusal(
        await close(
          oldSavings,
          { transferAccountId: brokerage, categoryId: MISSING_ID },
          422,
        ),
      );
      expect(category.error).toBe('UNKNOWN_CATEGORY');
      expect(category.message).toMatch(/^categoryId: /);
      expect(await transactionsOf(oldSavings)).toBe(1);
    });

    it('answers 404 for an account that does not exist, and 400 for a body of the wrong shape', async () => {
      expect(refusal(await close(MISSING_ID, {}, 404)).error).toBe(
        'ACCOUNT_NOT_FOUND',
      );
      const spare = await openAccount(ledger, { name: 'Spare' });
      await close(spare, { transferAccountId: 'not-an-id' }, 400);
    });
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

  describe('forced deletion (D-80)', () => {
    /** Previews the forced deletion of an account; answers the body. */
    const preview = async (id: string, status = 200) =>
      (
        await request(ledger.server)
          .post(`${ACCOUNTS}/${id}/forced-deletion/preview`)
          .expect(status)
      ).body as unknown;
    /** Deletes an account by force; answers the body. */
    const force = async (id: string, status = 200) =>
      (
        await request(ledger.server)
          .post(`${ACCOUNTS}/${id}/forced-deletion`)
          .expect(status)
      ).body as unknown;
    /** A transaction as the API answers it now. */
    const transaction = async (id: string) =>
      (await request(ledger.server).get(`${TRANSACTIONS}/${id}`).expect(200))
        .body as TransactionBody;
    /** A transfer between two accounts through the API. */
    const transfer = async (
      fromAccountId: string,
      toAccountId: string,
      amount: number,
      date: string,
      categoryId?: string,
    ) =>
      (
        await request(ledger.server)
          .post(TRANSFERS)
          .send({ fromAccountId, toAccountId, amount, date, categoryId })
          .expect(201)
      ).body as TransferBody;

    it('BAL-12: deleted by force, the account goes with its transactions, and the other sides of its transfers become regular', async () => {
      const card = await openAccount(ledger, { name: 'Old card' });
      const checking = await openAccount(ledger, {
        name: 'Checking',
        amount: 100000,
      });
      const { from } = await transfer(checking, card, 10000, '2026-06-01');
      const expected: ForcedDeletionBody = {
        transactions: 2,
        counterparts: 1,
        counterpartAccountIds: [checking],
      };

      // "shown with its warning": the preview writes nothing.
      expect(await preview(card)).toEqual(expected);
      expect(await transactionsOf(card)).toBe(2);
      expect((await transaction(from.id)).kind).toBe('TRANSFER');

      expect(await force(card)).toEqual(expected);

      await request(ledger.server).get(`${ACCOUNTS}/${card}`).expect(404);
      expect(await transactionsOf(card)).toBe(0);
      // An ex-transfer between two on-budget accounts has no category: it is
      // uncategorised now, as in Actual Budget.
      expect(await transaction(from.id)).toMatchObject({
        kind: 'REGULAR',
        amount: -10000,
        date: '2026-06-01',
        categoryId: null,
        payeeId: null,
        transferId: null,
        transferAccountId: null,
      });
      expect(await balanceAt(ledger, checking, '2026-11-01')).toBe(90000);
    });

    it('the other side of a transfer that crossed the boundary keeps its category', async () => {
      const checking = await openAccount(ledger, {
        name: 'Checking',
        amount: 100000,
      });
      const brokerage = await openAccount(ledger, {
        name: 'Brokerage',
        type: 'INVESTMENT',
        isOnBudget: false,
      });
      const { categoryId } = await createCategory(
        ledger,
        'Savings',
        'Investments',
      );
      const { from } = await transfer(
        checking,
        brokerage,
        30000,
        '2026-06-01',
        categoryId,
      );

      await force(brokerage);

      expect(await transaction(from.id)).toMatchObject({
        kind: 'REGULAR',
        amount: -30000,
        categoryId,
        transferId: null,
      });
    });

    it('D-147: a closed account is deleted by force, and its counterparts on a closed account are converted too, the accounts in order of id', async () => {
      const oldSavings = await openAccount(ledger, {
        name: 'Old savings',
        amount: 30000,
      });
      const oldCard = await openAccount(ledger, { name: 'Old card' });
      const checking = await openAccount(ledger, { name: 'Checking' });
      await transfer(checking, oldSavings, 5000, '2026-06-01');
      await close(oldSavings, { transferAccountId: oldCard });
      await close(oldCard, { transferAccountId: checking });
      const before = await request(ledger.server).get(ACCOUNTS).expect(200);

      expect(await force(oldSavings)).toEqual({
        transactions: 3,
        counterparts: 2,
        counterpartAccountIds: [oldCard, checking].sort(),
      });

      const after = await request(ledger.server).get(ACCOUNTS).expect(200);
      const others = (body: unknown) =>
        (body as AccountBody[]).filter((a) => a.id !== oldSavings);
      // Only kinds and links changed: no balance moved, "Old card" still closed.
      expect(others(after.body)).toEqual(others(before.body));
    });

    it('an account with no transaction but its starting balance is deleted by force too', async () => {
      const spare = await openAccount(ledger, { name: 'Spare' });

      expect(await force(spare)).toEqual({
        transactions: 1,
        counterparts: 0,
        counterpartAccountIds: [],
      });
      await request(ledger.server).get(`${ACCOUNTS}/${spare}`).expect(404);
    });

    it('answers 404 for an account that does not exist, and 400 for an id that is not a uuid', async () => {
      expect(refusal(await preview(MISSING_ID, 404)).error).toBe(
        'ACCOUNT_NOT_FOUND',
      );
      expect(refusal(await force(MISSING_ID, 404)).error).toBe(
        'ACCOUNT_NOT_FOUND',
      );
      await preview('not-an-id', 400);
      await force('not-an-id', 400);
    });
  });

  describe('POST /accounts/:id/reopen', () => {
    const reopen = async (id: string, status = 200) =>
      (
        await request(ledger.server)
          .post(`${ACCOUNTS}/${id}/reopen`)
          .expect(status)
      ).body as unknown;

    it('BAL-14: reopening a closed account', async () => {
      const oldSavings = await openAccount(ledger, {
        name: 'Old savings',
        amount: 30000,
      });
      const checking = await openAccount(ledger, {
        name: 'Checking',
        amount: 100000,
      });
      await close(oldSavings, { transferAccountId: checking });
      const history = await request(ledger.server)
        .get(`${ACCOUNTS}/${oldSavings}/balance-history`)
        .expect(200);

      const account = (await reopen(oldSavings)) as AccountBody;

      expect(account.closedAt).toBeNull();
      const after = await request(ledger.server)
        .get(`${ACCOUNTS}/${oldSavings}/balance-history`)
        .expect(200);
      expect(after.body).toEqual(history.body);

      await request(ledger.server)
        .post(TRANSFERS)
        .send({
          fromAccountId: checking,
          toAccountId: oldSavings,
          amount: 20000,
          date: '2026-12-01',
        })
        .expect(201);
      expect(await balanceAt(ledger, oldSavings, '2026-12-01')).toBe(20000);
    });

    it('reopening an account that is open changes nothing, not even updatedAt', async () => {
      const deposit = await openAccount(ledger, { name: 'Deposit' });
      const before = await request(ledger.server)
        .get(`${ACCOUNTS}/${deposit}`)
        .expect(200);

      expect(await reopen(deposit)).toEqual(before.body);
    });

    it('answers 404 for an account that does not exist', async () => {
      expect(refusal(await reopen(MISSING_ID, 404)).error).toBe(
        'ACCOUNT_NOT_FOUND',
      );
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

    it('GOL-8: not even by force, and the preview says so first', async () => {
      const holidays = await openAccount(ledger, {
        name: 'Holidays',
        amount: 20000,
      });
      await writeGoal(ledger, { name: 'Holidays 2027', accountId: holidays });

      for (const path of ['forced-deletion/preview', 'forced-deletion']) {
        const res = await request(ledger.server)
          .post(`${ACCOUNTS}/${holidays}/${path}`)
          .expect(409);
        expect((res.body as ErrorBody).error).toBe('ACCOUNT_HAS_GOAL');
        expect((res.body as ErrorBody).message).toContain('"Holidays 2027"');
      }
      expect(await transactionsOf(holidays)).toBe(1);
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

  describe('the rules that reference an account, on the edge seed (D-91)', () => {
    /** The rows of the rules, each table ordered by id. */
    const rules = async () => {
      const orderBy = { id: 'asc' } as const;
      return {
        rules: await ledger.db.rule.findMany({ orderBy }),
        conditions: await ledger.db.ruleCondition.findMany({ orderBy }),
        references: await ledger.db.ruleConditionReference.findMany({
          orderBy,
        }),
        actions: await ledger.db.ruleAction.findMany({ orderBy }),
      };
    };
    /** The id of an account of the seed, by name. */
    const accountNamed = async (name: string) =>
      (await ledger.db.account.findFirstOrThrow({ where: { name } })).id;

    beforeEach(async () => {
      await resetDatabase(ledger.db);
      const errors: string[] = [];
      const code = await run(
        ['edge', '--today', FIXTURE_TODAY, '--seed', '1'],
        { DATABASE_URL: process.env.DATABASE_URL, FIXED_USER_ID },
        { log: () => undefined, error: (line) => errors.push(line) },
      );
      expect({ code, errors }).toEqual({ code: 0, errors: [] });
      ledger.clock.set(new Date(`${FIXTURE_TODAY}T12:00:00.000Z`));
    });

    it('closing and reopening "Old card" leave its rules as they are', async () => {
      const oldCard = await accountNamed('Old card');
      const checking = await accountNamed('Checking');
      const before = await rules();

      await close(oldCard, { transferAccountId: checking });
      expect(await rules()).toEqual(before);

      await request(ledger.server)
        .post(`${ACCOUNTS}/${oldCard}/reopen`)
        .expect(200);
      expect(await rules()).toEqual(before);
    });

    it('deleting "Old card" by force leaves its "transfer to" rule with no action, and its account condition with no account', async () => {
      const oldCard = await accountNamed('Old card');
      const before = await rules();
      const transferTo = before.actions.filter((a) => a.accountId === oldCard);
      const accountIs = before.references.filter(
        (r) => r.accountId === oldCard,
      );
      expect(transferTo).toHaveLength(1);
      expect(accountIs).toHaveLength(1);

      await request(ledger.server)
        .post(`${ACCOUNTS}/${oldCard}/forced-deletion`)
        .expect(200);

      const after = await rules();
      // The rules and their conditions stay; only the two rows that named the
      // account go, by the cascade of their foreign keys.
      expect(after).toEqual({
        ...before,
        actions: before.actions.filter((a) => a.accountId !== oldCard),
        references: before.references.filter((r) => r.accountId !== oldCard),
      });
      // "description contains OLD CARD → transfer to Old card" has no action.
      expect(
        after.actions.filter((a) => a.ruleId === transferTo[0].ruleId),
      ).toEqual([]);
      // "account is Old card → category Bank › Other": a condition on a
      // deleted account, its action intact.
      const condition = after.conditions.find(
        (c) => c.id === accountIs[0].conditionId,
      );
      expect(condition?.field).toBe('ACCOUNT');
      expect(
        after.references.filter((r) => r.conditionId === condition?.id),
      ).toEqual([]);
      expect(
        after.actions.filter((a) => a.ruleId === condition?.ruleId),
      ).toMatchObject([{ type: 'SET_CATEGORY' }]);
    });

    it('"Spare" is deleted, and no rule changes', async () => {
      const spare = await accountNamed('Spare');
      const before = await rules();

      await request(ledger.server).delete(`${ACCOUNTS}/${spare}`).expect(204);

      expect(await rules()).toEqual(before);
    });
  });
});
