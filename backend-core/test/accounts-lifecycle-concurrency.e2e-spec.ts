import { Logger } from '@nestjs/common';
import request from 'supertest';
import {
  createLedgerApp,
  LedgerApp,
  resetWithFixedUser,
} from './support/ledger.js';
import { holdRowLock, lockWaiters } from './support/locks.js';
import {
  ACCOUNTS,
  balanceAt,
  ErrorBody,
  openAccount,
  TRANSACTIONS,
  TransferBody,
  TRANSFERS,
} from './support/transactions.js';

/** Sends a request now and answers its response when it comes. */
const send = (test: request.Test): Promise<request.Response> =>
  new Promise((resolve, reject) => {
    test.then(resolve, reject);
  });

/** The response of a request sent inside a held lock. */
const settled = (
  pending: Promise<request.Response> | undefined,
): Promise<request.Response> =>
  pending ?? Promise.reject(new Error('The request was not sent'));

/** What closing an account answers, the field these tests read. */
interface ClosureBody {
  closingTransfer: TransferBody | null;
}

// Closing, reopening and both deletions take the account lock (D-139): a
// write on the account queued before them lands first and is counted, one
// queued after them is refused or finds the account gone. Each test holds the
// lock of an account, sees the requests wait in pg_stat_activity in the order
// it sends them, then releases it.
describe('Account lifecycle under concurrent writes (E2E)', () => {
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

  it('a transaction written before the closure is moved with the balance', async () => {
    const oldSavings = await openAccount(ledger, {
      name: 'Old savings',
      amount: 30000,
    });
    const checking = await openAccount(ledger, { name: 'Checking' });

    let write: Promise<request.Response> | undefined;
    let close: Promise<request.Response> | undefined;
    await holdRowLock(ledger.db, 'Account', oldSavings, async () => {
      write = send(
        request(ledger.server)
          .post(TRANSACTIONS)
          .send({ accountId: oldSavings, date: '2026-10-20', amount: -5000 }),
      );
      expect(await lockWaiters(ledger.db, 1)).toBe(1);
      close = send(
        request(ledger.server)
          .post(`${ACCOUNTS}/${oldSavings}/close`)
          .send({ transferAccountId: checking }),
      );
      expect(await lockWaiters(ledger.db, 2)).toBe(2);
    });

    expect((await settled(write)).status).toBe(201);
    const closed = await settled(close);
    expect(closed.status).toBe(200);
    // The closure read the balance under the lock, after the transaction.
    expect((closed.body as ClosureBody).closingTransfer?.to.amount).toBe(25000);
    expect(await balanceAt(ledger, oldSavings, '2026-11-01')).toBe(0);
    expect(await balanceAt(ledger, checking, '2026-11-01')).toBe(25000);
  });

  it.each([
    ['a transaction on the account', 'transaction'],
    ['a transfer into it from another account', 'transfer'],
    ['the amount of the other side of a transfer with it', 'other side'],
  ] as const)(
    '%s, written after the closure, is refused (D-115)',
    async (_case, write) => {
      const oldSavings = await openAccount(ledger, {
        name: 'Old savings',
        amount: 30000,
      });
      const checking = await openAccount(ledger, {
        name: 'Checking',
        amount: 100000,
      });
      const pair = (
        await request(ledger.server)
          .post(TRANSFERS)
          .send({
            fromAccountId: checking,
            toAccountId: oldSavings,
            amount: 10000,
            date: '2026-08-01',
          })
          .expect(201)
      ).body as TransferBody;
      const writeRequest = () => {
        if (write === 'transaction') {
          return request(ledger.server)
            .post(TRANSACTIONS)
            .send({ accountId: oldSavings, date: '2026-10-20', amount: -5000 });
        }
        if (write === 'transfer') {
          return request(ledger.server).post(TRANSFERS).send({
            fromAccountId: checking,
            toAccountId: oldSavings,
            amount: 5000,
            date: '2026-10-20',
          });
        }
        return request(ledger.server)
          .patch(`${TRANSACTIONS}/${pair.from.id}`)
          .send({ amount: -15000 });
      };

      let close: Promise<request.Response> | undefined;
      let late: Promise<request.Response> | undefined;
      await holdRowLock(ledger.db, 'Account', oldSavings, async () => {
        close = send(
          request(ledger.server)
            .post(`${ACCOUNTS}/${oldSavings}/close`)
            .send({ transferAccountId: checking }),
        );
        expect(await lockWaiters(ledger.db, 1)).toBe(1);
        late = send(writeRequest());
        expect(await lockWaiters(ledger.db, 2)).toBe(2);
      });

      expect((await settled(close)).status).toBe(200);
      const refused = await settled(late);
      expect(refused.status).toBe(409);
      expect((refused.body as ErrorBody).error).toBe('ACCOUNT_CLOSED');
      // The balance stays the one the account had when it was closed.
      expect(await balanceAt(ledger, oldSavings, '2026-11-01')).toBe(0);
    },
  );
});
