import { Logger } from '@nestjs/common';
import request from 'supertest';
import {
  BUSY_RETRY_AFTER_SECONDS,
  ROW_LOCK_TIMEOUT_MS,
} from '../src/common/row-lock.js';
import { AccountLock } from '../src/modules/accounts/account-lock.js';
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

  describe('forced deletion', () => {
    /** An account with one REGULAR transaction and no transfer, and Checking. */
    const openTwo = async () => {
      const oldCard = await openAccount(ledger, { name: 'Old card' });
      const checking = await openAccount(ledger, {
        name: 'Checking',
        amount: 100000,
      });
      await request(ledger.server)
        .post(TRANSACTIONS)
        .send({ accountId: oldCard, date: '2026-06-01', amount: -2500 })
        .expect(201);
      return { oldCard, checking };
    };
    const transferRequest = (from: string, to: string) =>
      request(ledger.server).post(TRANSFERS).send({
        fromAccountId: from,
        toAccountId: to,
        amount: 10000,
        date: '2026-10-20',
      });
    const forceRequest = (id: string) =>
      request(ledger.server).post(`${ACCOUNTS}/${id}/forced-deletion`);

    it('takes the lock of the accounts of the other sides of its transfers too', async () => {
      const { oldCard, checking } = await openTwo();
      await transferRequest(checking, oldCard).expect(201);

      let force: Promise<request.Response> | undefined;
      await holdRowLock(ledger.db, 'Account', checking, async () => {
        force = send(forceRequest(oldCard));
        // It waits for Checking, where the other side of its transfer is.
        expect(await lockWaiters(ledger.db, 1)).toBe(1);
      });

      expect((await settled(force)).status).toBe(200);
    });

    it('a transfer written into the account before the deletion is converted with the others: the deletion reads the accounts again and starts once more', async () => {
      const { oldCard, checking } = await openTwo();
      const run = vi.spyOn(ledger.app.get(AccountLock), 'run');

      let transfer: Promise<request.Response> | undefined;
      let force: Promise<request.Response> | undefined;
      await holdRowLock(ledger.db, 'Account', oldCard, async () => {
        transfer = send(transferRequest(checking, oldCard));
        expect(await lockWaiters(ledger.db, 1)).toBe(1);
        // Read before the lock: no other side yet, so it locks Old card alone.
        force = send(forceRequest(oldCard));
        expect(await lockWaiters(ledger.db, 2)).toBe(2);
      });

      const written = await settled(transfer);
      expect(written.status).toBe(201);
      const deleted = await settled(force);
      expect(deleted.status).toBe(200);
      expect(deleted.body).toEqual({
        transactions: 3,
        counterparts: 1,
        counterpartAccountIds: [checking],
      });
      // It locked Old card alone, read the new transfer under the lock, and
      // started again with Checking locked too before converting its side.
      const deletionLocks = run.mock.calls
        .map(([ids]) => ids)
        .filter((ids) => ids[0] === oldCard);
      expect(deletionLocks).toEqual([[oldCard], [oldCard, checking]]);
      const side = await ledger.db.transaction.findUniqueOrThrow({
        where: { id: (written.body as TransferBody).from.id },
      });
      expect(side).toMatchObject({
        accountId: checking,
        kind: 'REGULAR',
        transferId: null,
        amount: -10000,
      });
      expect(await balanceAt(ledger, checking, '2026-11-01')).toBe(90000);
    });

    it('two forced deletions of the two accounts of a transfer both complete: the second finds the other account gone and starts again', async () => {
      const a = await openAccount(ledger, { name: 'A', amount: 50000 });
      const b = await openAccount(ledger, { name: 'B' });
      await transferRequest(a, b).expect(201);

      let first: Promise<request.Response> | undefined;
      let second: Promise<request.Response> | undefined;
      // Each locks A and B, in order of id: both wait on the lower one.
      await holdRowLock(ledger.db, 'Account', [a, b].sort()[0], async () => {
        first = send(forceRequest(a));
        expect(await lockWaiters(ledger.db, 1)).toBe(1);
        second = send(forceRequest(b));
        expect(await lockWaiters(ledger.db, 2)).toBe(2);
      });

      const deletedA = await settled(first);
      expect(deletedA.status).toBe(200);
      expect(deletedA.body).toMatchObject({ counterparts: 1 });
      // B's side became REGULAR with A's deletion: none is left to convert.
      const deletedB = await settled(second);
      expect(deletedB.status).toBe(200);
      expect(deletedB.body).toEqual({
        transactions: 2,
        counterparts: 0,
        counterpartAccountIds: [],
      });
      expect(await ledger.db.account.count()).toBe(0);
    });

    it('a transfer into the account after the deletion finds no account', async () => {
      const { oldCard, checking } = await openTwo();

      let force: Promise<request.Response> | undefined;
      let transfer: Promise<request.Response> | undefined;
      await holdRowLock(ledger.db, 'Account', oldCard, async () => {
        force = send(forceRequest(oldCard));
        expect(await lockWaiters(ledger.db, 1)).toBe(1);
        transfer = send(transferRequest(checking, oldCard));
        expect(await lockWaiters(ledger.db, 2)).toBe(2);
      });

      expect((await settled(force)).status).toBe(200);
      const refused = await settled(transfer);
      expect(refused.status).toBe(422);
      expect(refused.body).toMatchObject({ error: 'UNKNOWN_ACCOUNT' });
      expect((refused.body as ErrorBody).message).toMatch(/^toAccountId:/);
      expect(
        await ledger.db.transaction.count({ where: { accountId: checking } }),
      ).toBe(1);
    });
  });

  describe('no deadlock (D-139)', () => {
    it('two crosswise closures queue on the same lock: the second finds its destination closed', async () => {
      const a = await openAccount(ledger, { name: 'A', amount: 10000 });
      const b = await openAccount(ledger, { name: 'B', amount: 20000 });
      const closeInto = (id: string, into: string) =>
        send(
          request(ledger.server)
            .post(`${ACCOUNTS}/${id}/close`)
            .send({ transferAccountId: into }),
        );

      let first: Promise<request.Response> | undefined;
      let second: Promise<request.Response> | undefined;
      // Both lock A and B in order of id: both wait on the lower one.
      await holdRowLock(ledger.db, 'Account', [a, b].sort()[0], async () => {
        first = closeInto(a, b);
        expect(await lockWaiters(ledger.db, 1)).toBe(1);
        second = closeInto(b, a);
        expect(await lockWaiters(ledger.db, 2)).toBe(2);
      });

      expect((await settled(first)).status).toBe(200);
      const refused = await settled(second);
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ error: 'ACCOUNT_CLOSED' });
      expect((refused.body as ErrorBody).message).toContain('"A"');
      expect(await balanceAt(ledger, b, '2026-11-01')).toBe(30000);
    });

    it('a forced deletion and a transfer that share an account both complete', async () => {
      const a = await openAccount(ledger, { name: 'A' });
      const b = await openAccount(ledger, { name: 'B', amount: 50000 });
      const c = await openAccount(ledger, { name: 'C' });
      await request(ledger.server)
        .post(TRANSFERS)
        .send({
          fromAccountId: b,
          toAccountId: a,
          amount: 10000,
          date: '2026-06-01',
        })
        .expect(201);

      let force: Promise<request.Response> | undefined;
      let transfer: Promise<request.Response> | undefined;
      // The deletion locks A and B, the transfer B and C: both wait on B.
      await holdRowLock(ledger.db, 'Account', b, async () => {
        force = send(
          request(ledger.server).post(`${ACCOUNTS}/${a}/forced-deletion`),
        );
        expect(await lockWaiters(ledger.db, 1)).toBe(1);
        transfer = send(
          request(ledger.server).post(TRANSFERS).send({
            fromAccountId: b,
            toAccountId: c,
            amount: 5000,
            date: '2026-10-20',
          }),
        );
        expect(await lockWaiters(ledger.db, 2)).toBe(2);
      });

      expect((await settled(force)).status).toBe(200);
      expect((await settled(transfer)).status).toBe(201);
      expect(await balanceAt(ledger, b, '2026-11-01')).toBe(35000);
    });
  });

  it.each<[string, () => Promise<{ id: string; write: () => request.Test }>]>([
    [
      'POST /accounts/:id/close',
      async () => {
        const id = await openAccount(ledger, { name: 'Old', amount: 30000 });
        const into = await openAccount(ledger, { name: 'Checking' });
        return {
          id,
          write: () =>
            request(ledger.server)
              .post(`${ACCOUNTS}/${id}/close`)
              .send({ transferAccountId: into }),
        };
      },
    ],
    [
      'POST /accounts/:id/reopen',
      async () => {
        const id = await openAccount(ledger, { name: 'Old' });
        await request(ledger.server)
          .post(`${ACCOUNTS}/${id}/close`)
          .send({})
          .expect(200);
        return {
          id,
          write: () => request(ledger.server).post(`${ACCOUNTS}/${id}/reopen`),
        };
      },
    ],
    [
      'DELETE /accounts/:id',
      async () => {
        const id = await openAccount(ledger, { name: 'Spare' });
        return {
          id,
          write: () => request(ledger.server).delete(`${ACCOUNTS}/${id}`),
        };
      },
    ],
    [
      'POST /accounts/:id/forced-deletion',
      async () => {
        const id = await openAccount(ledger, { name: 'Old card' });
        await request(ledger.server)
          .post(TRANSACTIONS)
          .send({ accountId: id, date: '2026-06-01', amount: -2500 })
          .expect(201);
        return {
          id,
          write: () =>
            request(ledger.server).post(`${ACCOUNTS}/${id}/forced-deletion`),
        };
      },
    ],
  ])(
    'D-139: %s waits for the account lock no longer than the lock timeout, then answers 503 and writes nothing',
    async (_, setup) => {
      const { id, write } = await setup();
      const snapshot = async () => ({
        accounts: await ledger.db.account.findMany({ orderBy: { id: 'asc' } }),
        transactions: await ledger.db.transaction.findMany({
          orderBy: { id: 'asc' },
        }),
      });
      const before = await snapshot();
      let res: request.Response | undefined;

      await holdRowLock(
        ledger.db,
        'Account',
        id,
        async () => {
          res = await send(write());
        },
        ROW_LOCK_TIMEOUT_MS * 4,
      );

      expect(res?.status).toBe(503);
      expect(res?.headers['retry-after']).toBe(
        String(BUSY_RETRY_AFTER_SECONDS),
      );
      expect(res?.body).toMatchObject({ error: 'ACCOUNT_BUSY' });
      expect(await snapshot()).toEqual(before);
    },
    ROW_LOCK_TIMEOUT_MS * 6,
  );
});
