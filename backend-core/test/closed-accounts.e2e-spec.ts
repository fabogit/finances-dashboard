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
  openAccount,
  TransactionBody,
  TRANSACTIONS,
  TransferBody,
  TRANSFERS,
  writePayee,
} from './support/transactions.js';

/*
 * On a closed account only the classification of its transactions changes
 * (D-115, balances.md § Closing and deleting an account): a category, a
 * payee, notes; whatever would move its balance is refused with 409
 * ACCOUNT_CLOSED, from the other side of a transfer too. The transactions
 * module checks it under the account lock, on the state read there (#134).
 */
describe('Transactions of a closed account (E2E)', () => {
  let ledger: LedgerApp;

  beforeAll(async () => {
    // 2026-11-01 in the user's time zone (Europe/Rome).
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

  const post = async (path: string, body: object, status: number) =>
    (
      await request(ledger.server)
        .post(path)
        .send(body as Record<string, unknown>)
        .expect(status)
    ).body as unknown;

  const patch = async (id: string, body: object, status: number) =>
    (
      await request(ledger.server)
        .patch(`${TRANSACTIONS}/${id}`)
        .send(body as Record<string, unknown>)
        .expect(status)
    ).body as unknown;

  const remove = async (id: string, status: number) =>
    (
      await request(ledger.server)
        .delete(`${TRANSACTIONS}/${id}`)
        .expect(status)
    ).body as unknown;

  const closeAccount = (id: string, transferAccountId?: string) =>
    post(`${ACCOUNTS}/${id}/close`, { transferAccountId }, 200);

  /** Asserts a 409 ACCOUNT_CLOSED that invites to reopen the account. */
  const expectClosed = (body: unknown, name?: string) => {
    const { error, message } = body as ErrorBody;
    expect(error).toBe('ACCOUNT_CLOSED');
    expect(message).toContain('reopen');
    if (name) expect(message).toContain(`"${name}"`);
  };

  /**
   * BAL-16's "Old savings": a REGULAR −40.00 "Bookshop" of 2026-09-12 and a
   * transfer of 100.00 from "Checking" of 2026-08-01, closed today into
   * "Checking", so its balance is 0.00.
   */
  async function oldSavingsClosed() {
    const oldSavings = await openAccount(ledger, { name: 'Old savings' });
    const checking = await openAccount(ledger, {
      name: 'Checking',
      amount: 100000,
    });
    const bookshop = (
      (await post(
        TRANSACTIONS,
        {
          accountId: oldSavings,
          date: '2026-09-12',
          amount: -4000,
          notes: 'Bookshop',
        },
        201,
      )) as TransactionBody
    ).id;
    const transfer = (await post(
      TRANSFERS,
      {
        fromAccountId: checking,
        toAccountId: oldSavings,
        amount: 10000,
        date: '2026-08-01',
      },
      201,
    )) as TransferBody;
    await closeAccount(oldSavings, checking);
    return {
      oldSavings,
      checking,
      bookshop,
      checkingSide: transfer.from.id,
      savingsSide: transfer.to.id,
    };
  }

  it('BAL-16: on a closed account only the classification of a transaction changes', async () => {
    const { oldSavings, bookshop, checkingSide } = await oldSavingsClosed();
    const { categoryId } = await createCategory(ledger, 'Leisure', 'Books');
    const before = [
      await balanceAt(ledger, oldSavings, '2026-09-12'),
      await balanceAt(ledger, oldSavings, '2026-11-01'),
    ];

    const edited = (await patch(
      bookshop,
      { categoryId, notes: 'Bookshop, two novels' },
      200,
    )) as TransactionBody;
    expect(edited).toMatchObject({ categoryId, notes: 'Bookshop, two novels' });
    expect([
      await balanceAt(ledger, oldSavings, '2026-09-12'),
      await balanceAt(ledger, oldSavings, '2026-11-01'),
    ]).toEqual(before);

    expectClosed(await patch(bookshop, { amount: -4500 }, 409));
    expectClosed(await patch(bookshop, { date: '2026-09-13' }, 409));
    expectClosed(await remove(bookshop, 409));

    // The side on "Checking": its amount and its deletion are shared.
    expectClosed(
      await patch(checkingSide, { amount: -12000 }, 409),
      'Old savings',
    );
    expectClosed(await remove(checkingSide, 409), 'Old savings');
    expect(await balanceAt(ledger, oldSavings, '2026-11-01')).toBe(0);

    // Reopened, the account accepts the change.
    await post(`${ACCOUNTS}/${oldSavings}/reopen`, {}, 200);
    await patch(bookshop, { amount: -4500 }, 200);
    expect(await balanceAt(ledger, oldSavings, '2026-09-11')).toBe(10000);
    expect(await balanceAt(ledger, oldSavings, '2026-09-12')).toBe(5500);
    expect(await balanceAt(ledger, oldSavings, '2026-11-01')).toBe(-500);
  });

  it('BAL-9: a transaction added to a closed account is rejected', async () => {
    const { oldSavings } = await oldSavingsClosed();

    expectClosed(
      await post(
        TRANSACTIONS,
        { accountId: oldSavings, date: '2026-11-05', amount: -2000 },
        409,
      ),
    );
    expect(await balanceAt(ledger, oldSavings, '2026-11-05')).toBe(0);
  });

  it('an amount or a date sent with the value the transaction has is no change, and is accepted', async () => {
    const { bookshop } = await oldSavingsClosed();
    const { categoryId } = await createCategory(ledger, 'Leisure', 'Books');

    const edited = (await patch(
      bookshop,
      { amount: -4000, date: '2026-09-12', categoryId },
      200,
    )) as TransactionBody;

    expect(edited).toMatchObject({
      amount: -4000,
      date: '2026-09-12',
      categoryId,
    });
  });

  it('the other side of a transfer to a closed account keeps its own date, and shares its notes', async () => {
    const { checkingSide, savingsSide } = await oldSavingsClosed();

    const moved = (await patch(
      checkingSide,
      { date: '2026-07-31', notes: 'Emergency fund' },
      200,
    )) as TransactionBody;
    expect(moved).toMatchObject({
      date: '2026-07-31',
      notes: 'Emergency fund',
    });

    const other = await request(ledger.server)
      .get(`${TRANSACTIONS}/${savingsSide}`)
      .expect(200);
    expect(other.body as TransactionBody).toMatchObject({
      date: '2026-08-01',
      notes: 'Emergency fund',
    });
  });

  it('an adjustment of a closed account converts into a regular transaction, and takes a payee', async () => {
    const deposit = await openAccount(ledger, {
      name: 'Deposit',
      amount: 100000,
    });
    const checking = await openAccount(ledger, { name: 'Checking' });
    const adjustment = (
      (await post(
        `${ACCOUNTS}/${deposit}/balance-adjustments`,
        { balance: 99550, date: '2026-10-31' },
        200,
      )) as { adjustment: { id: string } }
    ).adjustment.id;
    await closeAccount(deposit, checking);
    const payeeId = await writePayee(ledger, 'Bank');

    const converted = (await patch(
      adjustment,
      { kind: 'REGULAR' },
      200,
    )) as TransactionBody;
    expect(converted).toMatchObject({ kind: 'REGULAR', amount: -450 });

    const paid = (await patch(adjustment, { payeeId }, 200)) as TransactionBody;
    expect(paid.payeeId).toBe(payeeId);
    expect(await balanceAt(ledger, deposit, '2026-11-01')).toBe(0);
  });

  it('no transfer is recorded to or from a closed account, in any way', async () => {
    const { oldSavings, checking, bookshop } = await oldSavingsClosed();
    const deposit = await openAccount(ledger, { name: 'Deposit' });
    const rent = (
      (await post(
        TRANSACTIONS,
        { accountId: checking, date: '2026-10-05', amount: 4000 },
        201,
      )) as TransactionBody
    ).id;

    expectClosed(
      await post(
        TRANSFERS,
        {
          fromAccountId: checking,
          toAccountId: oldSavings,
          amount: 2000,
          date: '2026-11-01',
        },
        409,
      ),
      'Old savings',
    );
    expectClosed(
      await post(
        TRANSFERS,
        {
          fromAccountId: oldSavings,
          toAccountId: checking,
          amount: 2000,
          date: '2026-11-01',
        },
        409,
      ),
      'Old savings',
    );
    // From a transaction of the closed account, or onto it.
    expectClosed(
      await post(
        `${TRANSFERS}/from-transaction`,
        { transactionId: bookshop, accountId: deposit },
        409,
      ),
      'Old savings',
    );
    expectClosed(
      await post(
        `${TRANSFERS}/from-transaction`,
        { transactionId: rent, accountId: oldSavings },
        409,
      ),
      'Old savings',
    );
    // Linking a transaction of the closed account.
    expectClosed(
      await post(
        `${TRANSFERS}/links`,
        { transactionIds: [bookshop, rent] },
        409,
      ),
      'Old savings',
    );
    expect(await balanceAt(ledger, oldSavings, '2026-11-01')).toBe(0);
  });
});
