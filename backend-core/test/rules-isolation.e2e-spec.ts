import { Logger } from '@nestjs/common';
import request from 'supertest';
import { ScopedTransaction } from '../src/modules/payees/payee-lock.js';
import {
  lockRuleList,
  lockTransactions,
  shareAccounts,
  sharePayees,
} from '../src/modules/rules/rule-lock.js';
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
import { writePayeeRule } from './support/payees.js';
import {
  APPLICATION,
  ApplicationPreviewBody,
  createRule,
  listRules,
  onPayee,
  onText,
  RuleBody,
  RulePart,
  RULES,
  setCategory,
  setNotes,
  setPayee,
  transferTo,
  writeBankRows,
} from './support/rules.js';
import {
  openAccount,
  TRANSACTIONS,
  writePayee,
} from './support/transactions.js';

// Another user's rule answers 404 in the path; in a body, whatever is another
// user's answers like what does not exist, and nothing of theirs changes
// (D-48). Each raw query of the module reads only the rows of the user in the
// context (D-130).
describe('Rules isolation (E2E)', () => {
  let ledger: LedgerApp;
  let other: string;
  const others = {
    account: '',
    category: '',
    payee: '',
    rule: '',
    transaction: '',
  };
  let mine: RuleBody;

  const post = (url: string, body: object) =>
    request(ledger.server).post(url).send(body);

  /** Everything of the other user that a request could touch. */
  const othersRows = async () => {
    const of = { where: { userId: other }, orderBy: { id: 'asc' as const } };
    return {
      rules: await ledger.db.rule.findMany(of),
      conditions: await ledger.db.ruleCondition.findMany(of),
      references: await ledger.db.ruleConditionReference.findMany(of),
      actions: await ledger.db.ruleAction.findMany(of),
      transactions: await ledger.db.transaction.findMany(of),
    };
  };

  beforeAll(async () => {
    ledger = await createLedgerApp(new Date('2026-11-10T12:00:00.000Z'));
  });

  beforeEach(async () => {
    await resetWithFixedUser(ledger.db);
    other = await createUser(ledger.db);
    others.account = await createAccount(ledger.db, other, 'Checking');
    others.category = await createCategory(
      ledger.db,
      other,
      await createGroup(ledger.db, other, 'Food'),
      'Groceries',
    );
    others.payee = await writePayee(ledger, 'Esselunga', other);
    [others.transaction] = await writeBankRows(
      ledger,
      [{ accountId: others.account, importedPayee: 'X' }],
      other,
    );
    // It matches the "X" of anyone's transactions.
    others.rule = await writePayeeRule(
      ledger,
      { setsPayee: others.payee, setsNotes: 'theirs' },
      other,
    );
    mine = await createRule(
      ledger,
      [onText('IMPORTED_PAYEE', 'X')],
      [setNotes('mine')],
    );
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
    ['patch', '', {}],
    ['patch', '', { conditionsOp: 'ANY' }],
    ['delete', '', {}],
    ['post', '/move', { beforeRuleId: null }],
  ] as const)(
    "%s /rules/:id%s answers 404 to another user's rule",
    async (method, path, body) => {
      const before = await othersRows();
      for (const id of [others.rule, MISSING_ID]) {
        const agent = request(ledger.server);
        const res = await agent[method](`${RULES}/${id}${path}`)
          .send(body)
          .expect(404);
        expect(res.body).toMatchObject({
          error: 'RULE_NOT_FOUND',
          message: 'Rule not found',
        });
      }
      expect(await othersRows()).toEqual(before);
    },
  );

  it.each<[string, () => RulePart[], () => RulePart[]]>([
    ['UNKNOWN_PAYEE', () => [onPayee(others.payee)], () => mine.actions],
    [
      'UNKNOWN_ACCOUNT',
      () => [
        { field: 'ACCOUNT', operator: 'IS', accountIds: [others.account] },
      ],
      () => mine.actions,
    ],
    ['UNKNOWN_PAYEE', () => mine.conditions, () => [setPayee(others.payee)]],
    [
      'UNKNOWN_CATEGORY',
      () => mine.conditions,
      () => [setCategory(others.category)],
    ],
    [
      'UNKNOWN_ACCOUNT',
      () => mine.conditions,
      () => [transferTo(others.account)],
    ],
  ])(
    'a rule that names a row of another user answers 422 %s',
    async (error, conditions, actions) => {
      const body = {
        conditionsOp: 'ALL',
        conditions: conditions(),
        actions: actions(),
      };
      for (const res of [
        await post(RULES, body),
        await request(ledger.server).patch(`${RULES}/${mine.id}`).send(body),
      ]) {
        expect(res.status).toBe(422);
        expect(res.body).toMatchObject({ error });
      }
      expect(await listRules(ledger)).toEqual([mine]);
    },
  );

  it("a move, a preview and a confirmation do not name another user's rule or transaction", async () => {
    const before = await othersRows();
    const item = {
      transactionId: others.transaction,
      version: 'A'.repeat(22),
    };
    for (const [url, body, error] of [
      [
        `${RULES}/${mine.id}/move`,
        { beforeRuleId: others.rule },
        'UNKNOWN_RULE',
      ],
      [`${APPLICATION}/preview`, { ruleIds: [others.rule] }, 'UNKNOWN_RULE'],
      [APPLICATION, { ruleIds: [others.rule], items: [item] }, 'UNKNOWN_RULE'],
      [APPLICATION, { ruleIds: null, items: [item] }, 'UNKNOWN_TRANSACTION'],
    ] as const) {
      const res = await post(url, body).expect(422);
      expect(res.body).toMatchObject({ error });
    }
    expect(await othersRows()).toEqual(before);
  });

  it("runs only the user's rules, on the user's transactions", async () => {
    const before = await othersRows();
    const accountId = await openAccount(ledger, { name: 'Checking' });
    const [transactionId] = await writeBankRows(ledger, [
      { accountId, importedPayee: 'X' },
    ]);
    const preview = await post(`${APPLICATION}/preview`, {
      ruleIds: null,
    }).expect(200);
    const { changes, evaluated } = preview.body as ApplicationPreviewBody;
    expect(evaluated).toBe(1);
    expect(changes).toMatchObject([
      {
        transactionId,
        payeeId: null,
        notes: { to: 'mine', ruleId: mine.id },
      },
    ]);
    const filtered = await post(`${APPLICATION}/preview`, {
      ruleIds: null,
      accountIds: [others.account],
    }).expect(200);
    expect(filtered.body).toMatchObject({ changes: [], evaluated: 0 });

    // By hand: a rule of the other user that matches everything stays theirs.
    await ledger.db.ruleCondition.updateMany({
      where: { userId: other },
      data: { field: 'AMOUNT_OUT', operator: 'GREATER_THAN', amount: 0 },
    });
    const created = await post(TRANSACTIONS, {
      accountId,
      date: '2026-11-05',
      amount: -100,
    }).expect(201);
    expect(created.body).toMatchObject({ payeeId: null, notes: null });
    expect((await othersRows()).transactions).toEqual(before.transactions);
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

    it("the lock of the list does not wait for another user's list", async () => {
      await holdRowLock(ledger.db, 'User', other, async () => {
        const { ms } = await timed((tx) => lockRuleList(tx, FIXED_USER_ID));
        expect(ms).toBeLessThan(NO_WAIT_MS);
      });
    });

    it.each([
      ['Account', shareAccounts, () => others.account],
      ['Payee', sharePayees, () => others.payee],
    ] as const)(
      "the %s lock neither finds nor waits for another user's row",
      async (table, share, id) => {
        await holdRowLock(ledger.db, table, id(), async () => {
          const { value, ms } = await timed((tx) =>
            share(tx, FIXED_USER_ID, [id()]),
          );
          expect(value.size).toBe(0);
          expect(ms).toBeLessThan(NO_WAIT_MS);
        });
      },
    );

    it("the lock of the transactions neither finds nor waits for another user's", async () => {
      await holdRowLock(
        ledger.db,
        'Transaction',
        others.transaction,
        async () => {
          const { value, ms } = await timed((tx) =>
            lockTransactions(tx, FIXED_USER_ID, [others.transaction]),
          );
          expect(value).toEqual([]);
          expect(ms).toBeLessThan(NO_WAIT_MS);
        },
      );
    });
  });
});
