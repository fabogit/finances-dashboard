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
  TransactionBody,
  TRANSACTIONS,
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

// Every write of a transaction takes the lock of its accounts and reads again
// under it what it decides on (D-139, K-Q3). Each test holds a lock, sees the
// requests wait in pg_stat_activity, then releases it: the requests run in the
// order they queued, one after the other.
describe('Transactions under concurrent writes (E2E)', () => {
  let ledger: LedgerApp;

  beforeAll(async () => {
    ledger = await createLedgerApp(new Date('2026-11-10T12:00:00.000Z'));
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

  it('D-65: a transaction against a starting balance moved at the same time is rejected', async () => {
    const fineco = await openAccount(ledger, {
      name: 'Fineco',
      amount: 100000,
      date: '2026-03-01',
    });

    let move: Promise<request.Response> | undefined;
    let create: Promise<request.Response> | undefined;
    await holdRowLock(ledger.db, 'Account', fineco, async () => {
      move = send(
        request(ledger.server)
          .patch(`${ACCOUNTS}/${fineco}/starting-balance`)
          .send({ date: '2026-04-01' }),
      );
      expect(await lockWaiters(ledger.db, 1)).toBe(1);
      create = send(
        request(ledger.server)
          .post(TRANSACTIONS)
          .send({ accountId: fineco, date: '2026-03-15', amount: -5000 }),
      );
      expect(await lockWaiters(ledger.db, 2)).toBe(2);
    });

    expect((await settled(move)).status).toBe(200);
    const res = await settled(create);
    expect(res.status).toBe(422);
    expect((res.body as ErrorBody).error).toBe('DATE_BEFORE_STARTING_BALANCE');
    expect(await ledger.db.transaction.count()).toBe(1);
  });

  it('D-139: moving the date of a transaction and confirming a balance run one after the other', async () => {
    const checking = await openAccount(ledger, {
      name: 'Checking',
      amount: 100000,
      date: '2026-10-01',
    });
    const rent = (
      (
        await request(ledger.server)
          .post(TRANSACTIONS)
          .send({ accountId: checking, date: '2026-10-20', amount: -10000 })
          .expect(201)
      ).body as TransactionBody
    ).id;

    let move: Promise<request.Response> | undefined;
    let confirm: Promise<request.Response> | undefined;
    await holdRowLock(ledger.db, 'Account', checking, async () => {
      move = send(
        request(ledger.server)
          .patch(`${TRANSACTIONS}/${rent}`)
          .send({ date: '2026-11-05' }),
      );
      expect(await lockWaiters(ledger.db, 1)).toBe(1);
      confirm = send(
        request(ledger.server)
          .post(`${ACCOUNTS}/${checking}/balance-adjustments`)
          .send({ balance: 100000, date: '2026-10-31' }),
      );
      expect(await lockWaiters(ledger.db, 2)).toBe(2);
    });

    expect((await settled(move)).status).toBe(200);
    const res = await settled(confirm);
    expect(res.status).toBe(200);
    // The confirmation read the moved date under the lock: no difference.
    expect((res.body as { adjustment: unknown }).adjustment).toBeNull();
    expect(await balanceAt(ledger, checking, '2026-10-31')).toBe(100000);
    expect(await balanceAt(ledger, checking, '2026-11-05')).toBe(90000);
  });
});
