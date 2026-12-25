import { Logger } from '@nestjs/common';
import request from 'supertest';
import {
  lockPayees,
  lockTransactionsOf,
  ScopedTransaction,
  shareCategories,
} from '../src/modules/payees/payee-lock.js';
import { PayeeMissingError } from '../src/modules/payees/payees.errors.js';
import { PayeesRepository } from '../src/modules/payees/payees.repository.js';
import {
  createAccount,
  createCategory,
  createGroup,
  createUser,
} from './support/database.js';
import { MISSING_ID } from './support/ids.js';
import {
  asUser,
  createLedgerApp,
  FIXED_USER_ID,
  LedgerApp,
  resetWithFixedUser,
} from './support/ledger.js';
import { holdRowLock, NO_WAIT_MS } from './support/locks.js';
import {
  PAYEES,
  writePayeeRule,
  writePayeeTransactions,
} from './support/payees.js';
import { writePayee } from './support/transactions.js';

// Another user's payee answers 404 in the path, and in a body it answers like
// one that does not exist; nothing of the other user changes (D-48). Each raw
// query of the module reads only the rows of the user in the context (D-130).
describe('Payees isolation (E2E)', () => {
  let ledger: LedgerApp;
  let other: string;
  let othersPayee: string;
  let othersCategory: string;
  let othersTransaction: string;
  let mine: string;

  /** Everything of the other user that a request could touch. */
  const othersRows = async () => {
    const of = { where: { userId: other }, orderBy: { id: 'asc' as const } };
    return {
      payees: await ledger.db.payee.findMany(of),
      transactions: await ledger.db.transaction.findMany(of),
      references: await ledger.db.ruleConditionReference.findMany(of),
      actions: await ledger.db.ruleAction.findMany(of),
    };
  };

  beforeAll(async () => {
    ledger = await createLedgerApp(new Date('2026-11-10T12:00:00.000Z'));
  });

  beforeEach(async () => {
    await resetWithFixedUser(ledger.db);
    other = await createUser(ledger.db);
    othersCategory = await createCategory(
      ledger.db,
      other,
      await createGroup(ledger.db, other, 'Food'),
      'Groceries',
    );
    othersPayee = await writePayee(ledger, 'Esselunga', other);
    await ledger.db.payee.update({
      where: { id: othersPayee },
      data: { defaultCategoryId: othersCategory },
    });
    [othersTransaction] = await writePayeeTransactions(
      ledger,
      {
        accountId: await createAccount(ledger.db, other, 'Checking'),
        payeeId: othersPayee,
        count: 3,
      },
      other,
    );
    await writePayeeRule(
      ledger,
      {
        tests: { operator: 'IS', payeeIds: [othersPayee] },
        setsPayee: othersPayee,
      },
      other,
    );
    mine = await writePayee(ledger, 'Coop');
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await ledger.app.close();
    await ledger.db.$disconnect();
  });

  it.each([
    ['patch', '', () => ({ name: 'Mine' })],
    ['post', '/merge/preview', () => ({ targetPayeeId: mine })],
    ['post', '/merge', () => ({ targetPayeeId: mine })],
    ['post', '/deletion/preview', () => ({})],
    ['post', '/deletion', () => ({})],
  ] as const)(
    "%s /payees/:id%s answers 404 to another user's payee",
    async (method, path, body) => {
      const before = await othersRows();
      const answers = await Promise.all(
        [othersPayee, MISSING_ID].map((id) =>
          request(ledger.server)[method](`${PAYEES}/${id}${path}`).send(body()),
        ),
      );
      for (const res of answers) {
        expect(res.status).toBe(404);
        expect(res.body).toMatchObject({
          error: 'PAYEE_NOT_FOUND',
          message: 'Payee not found',
        });
      }
      expect(await othersRows()).toEqual(before);
    },
  );

  it("answers 422 to another user's target or default category, as to a missing one", async () => {
    const before = await othersRows();
    for (const [targetPayeeId, defaultCategoryId] of [
      [othersPayee, othersCategory],
      [MISSING_ID, MISSING_ID],
    ]) {
      for (const path of ['merge/preview', 'merge']) {
        const res = await request(ledger.server)
          .post(`${PAYEES}/${mine}/${path}`)
          .send({ targetPayeeId })
          .expect(422);
        expect(res.body).toMatchObject({ error: 'UNKNOWN_MERGE_TARGET' });
      }
      for (const res of [
        await request(ledger.server)
          .post(PAYEES)
          .send({ name: 'New', defaultCategoryId }),
        await request(ledger.server)
          .patch(`${PAYEES}/${mine}`)
          .send({ defaultCategoryId }),
      ]) {
        expect(res.status).toBe(422);
        expect(res.body).toMatchObject({ error: 'UNKNOWN_DEFAULT_CATEGORY' });
      }
    }
    expect(await othersRows()).toEqual(before);
  });

  it("lists, creates, merges and deletes without touching the other user's payee of the same name", async () => {
    const before = await othersRows();
    const { id } = (
      await request(ledger.server)
        .post(PAYEES)
        .send({ name: 'Esselunga' })
        .expect(201)
    ).body as { id: string };
    const list = await request(ledger.server).get(PAYEES).expect(200);
    expect((list.body as { id: string }[]).map((p) => p.id)).toEqual([
      mine,
      id,
    ]);
    await request(ledger.server)
      .post(`${PAYEES}/${id}/merge`)
      .send({ targetPayeeId: mine })
      .expect(200);
    await request(ledger.server).post(`${PAYEES}/${mine}/deletion`).expect(200);
    expect(await othersRows()).toEqual(before);
  });

  describe('raw queries (D-130)', () => {
    /** Runs `work` in a transaction of the fixed user, and how long it took. */
    const timed = async <T>(work: (tx: ScopedTransaction) => Promise<T>) => {
      const started = Date.now();
      const value = await asUser(ledger, FIXED_USER_ID, (prisma) =>
        prisma.$transaction((tx) => work(tx)),
      );
      return { value, ms: Date.now() - started };
    };

    it("the payee lock neither finds nor waits for another user's payee", async () => {
      await holdRowLock(ledger.db, 'Payee', othersPayee, async () => {
        const asRemoved = await timed((tx) =>
          lockPayees(tx, FIXED_USER_ID, othersPayee, null),
        );
        expect(asRemoved.value.size).toBe(0);
        const asTarget = await timed((tx) =>
          lockPayees(tx, FIXED_USER_ID, mine, othersPayee),
        );
        expect([...asTarget.value.keys()]).toEqual([mine]);
        expect(asRemoved.ms + asTarget.ms).toBeLessThan(NO_WAIT_MS);
      });
    });

    it("the category lock does not wait for another user's category", async () => {
      await holdRowLock(ledger.db, 'Category', othersCategory, async () => {
        const { ms } = await timed((tx) =>
          shareCategories(tx, FIXED_USER_ID, [othersCategory]),
        );
        expect(ms).toBeLessThan(NO_WAIT_MS);
      });
    });

    it("the transaction lock does not wait for another user's transactions", async () => {
      await holdRowLock(
        ledger.db,
        'Transaction',
        othersTransaction,
        async () => {
          const { ms } = await timed((tx) =>
            lockTransactionsOf(tx, FIXED_USER_ID, othersPayee),
          );
          expect(ms).toBeLessThan(NO_WAIT_MS);
        },
      );
    });

    it("a removal does not start on another user's payee", async () => {
      const repository = ledger.app.get(PayeesRepository);
      const work = vi.fn();
      await expect(
        asUser(ledger, FIXED_USER_ID, () =>
          repository.withRemoval(othersPayee, null, work),
        ),
      ).rejects.toBeInstanceOf(PayeeMissingError);
      expect(work).not.toHaveBeenCalled();
    });
  });
});
