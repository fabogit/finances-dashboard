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

  it('D-139: two transfers in opposite directions between the same accounts both succeed, with no deadlock', async () => {
    const one = await openAccount(ledger, { name: 'One', amount: 100000 });
    const two = await openAccount(ledger, { name: 'Two', amount: 100000 });
    // The bodies are built on the order of the ids, not of the names: the
    // test holds the account with the lower id, and each request names the
    // two accounts in another order.
    const [low, high] = [one, two].sort();
    const send2 = (from: string, to: string, amount: number) =>
      send(
        request(ledger.server)
          .post(TRANSFERS)
          .send({
            fromAccountId: from,
            toAccountId: to,
            amount,
            date: '2026-10-10',
          }),
      );

    let lowToHigh: Promise<request.Response> | undefined;
    let highToLow: Promise<request.Response> | undefined;
    await holdRowLock(ledger.db, 'Account', low, async () => {
      lowToHigh = send2(low, high, 10000);
      expect(await lockWaiters(ledger.db, 1)).toBe(1);
      highToLow = send2(high, low, 5000);
      expect(await lockWaiters(ledger.db, 2)).toBe(2);
    });

    expect((await settled(lowToHigh)).status).toBe(201);
    expect((await settled(highToLow)).status).toBe(201);
    expect(await balanceAt(ledger, low, '2026-10-10')).toBe(95000);
    expect(await balanceAt(ledger, high, '2026-10-10')).toBe(105000);
  });

  it('D-114: a transfer against a starting balance of the other account moved at the same time is rejected', async () => {
    const checking = await openAccount(ledger, {
      name: 'Checking',
      date: '2026-01-01',
    });
    const deposit = await openAccount(ledger, {
      name: 'Deposit',
      amount: 100000,
      date: '2026-02-01',
    });

    let move: Promise<request.Response> | undefined;
    let transfer: Promise<request.Response> | undefined;
    await holdRowLock(ledger.db, 'Account', deposit, async () => {
      move = send(
        request(ledger.server)
          .patch(`${ACCOUNTS}/${deposit}/starting-balance`)
          .send({ date: '2026-06-01' }),
      );
      expect(await lockWaiters(ledger.db, 1)).toBe(1);
      transfer = send(
        request(ledger.server).post(TRANSFERS).send({
          fromAccountId: checking,
          toAccountId: deposit,
          amount: 30000,
          date: '2026-03-01',
        }),
      );
      expect(await lockWaiters(ledger.db, 2)).toBe(2);
    });

    expect((await settled(move)).status).toBe(200);
    const res = await settled(transfer);
    expect(res.status).toBe(422);
    expect((res.body as ErrorBody).error).toBe(
      'COUNTERPART_BEFORE_STARTING_BALANCE',
    );
    expect(await ledger.db.transaction.count()).toBe(2);
  });
});
