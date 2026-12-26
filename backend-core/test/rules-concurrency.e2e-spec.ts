import { Logger } from '@nestjs/common';
import request from 'supertest';
import {
  BUSY_RETRY_AFTER_SECONDS,
  ROW_LOCK_TIMEOUT_MS,
} from '../src/common/row-lock.js';
import {
  createLedgerApp,
  FIXED_USER_ID,
  LedgerApp,
  resetWithFixedUser,
} from './support/ledger.js';
import { holdRowLock, lockWaiters, send } from './support/locks.js';
import { PAYEES } from './support/payees.js';
import {
  APPLICATION,
  ApplicationPreviewBody,
  createRule,
  listRules,
  onPayee,
  onText,
  RULES,
  setCategory,
  setNotes,
  setPayee,
  writeBankRows,
} from './support/rules.js';
import {
  ACCOUNTS,
  createCategory,
  openAccount,
  TRANSACTIONS,
  writePayee,
} from './support/transactions.js';

// Every write of the rules holds the user's list, after the accounts and
// before the categories and the payees; a confirmation on existing
// transactions holds their accounts, then what it sets, then the transactions
// (rules-payees.md § Concurrent writes).
describe('Rules under concurrent writes (E2E)', () => {
  let ledger: LedgerApp;
  let checking: string;

  const post = (url: string, body: object = {}) =>
    request(ledger.server).post(url).send(body);
  const patch = (url: string, body: object) =>
    request(ledger.server).patch(url).send(body);
  const merge = (id: string, targetPayeeId: string) =>
    post(`${PAYEES}/${id}/merge`, { targetPayeeId });
  const ruleWithNotes = (text: string) => ({
    conditionsOp: 'ALL',
    conditions: [onText('DESCRIPTION', text)],
    actions: [setNotes(text)],
  });
  const ruleSetting = (payeeId: string) => ({
    conditionsOp: 'ALL',
    conditions: [onText('DESCRIPTION', 'x')],
    actions: [setPayee(payeeId)],
  });
  const simple = async (text: string) =>
    (await createRule(ledger, [onText('DESCRIPTION', text)], [setNotes(text)]))
      .id;

  /**
   * Holds the lock of a row while it sends the requests one after the other,
   * each once the one before it waits; answers their responses.
   */
  const queued = async (
    table: 'User' | 'Account' | 'Category' | 'Transaction',
    id: string,
    requests: (() => request.Test)[],
  ): Promise<request.Response[]> => {
    const pending: Promise<request.Response>[] = [];
    await holdRowLock(ledger.db, table, id, async () => {
      for (const next of requests) {
        pending.push(send(next()));
        expect(await lockWaiters(ledger.db, pending.length)).toBe(
          pending.length,
        );
      }
    });
    return Promise.all(pending);
  };

  /** The preview of every rule, and its confirmation, to send later. */
  const confirmation = async (): Promise<() => request.Test> => {
    const res = await post(`${APPLICATION}/preview`, { ruleIds: null }).expect(
      200,
    );
    const { changes } = res.body as ApplicationPreviewBody;
    const items = changes.map(({ transactionId, version }) => ({
      transactionId,
      version,
    }));
    return () => post(APPLICATION, { ruleIds: null, items });
  };

  beforeAll(async () => {
    ledger = await createLedgerApp(new Date('2026-11-10T12:00:00.000Z'));
  });

  beforeEach(async () => {
    await resetWithFixedUser(ledger.db);
    checking = await openAccount(ledger, { name: 'Checking' });
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await ledger.app.close();
    await ledger.db.$disconnect();
  });

  describe('two writes of the list', () => {
    it('two creations take two places', async () => {
      const answers = await queued('User', FIXED_USER_ID, [
        () => post(RULES, ruleWithNotes('a')),
        () => post(RULES, ruleWithNotes('b')),
      ]);
      expect(answers.map(({ status }) => status)).toEqual([201, 201]);
      expect((await listRules(ledger)).map((rule) => rule.position)).toEqual([
        1, 2,
      ]);
    });

    it('two moves both hold', async () => {
      const ids: string[] = [];
      for (const text of ['a', 'b', 'c', 'd']) ids.push(await simple(text));
      const [a, b, c, d] = ids;
      const answers = await queued('User', FIXED_USER_ID, [
        () => post(`${RULES}/${d}/move`, { beforeRuleId: a }),
        () => post(`${RULES}/${b}/move`, { beforeRuleId: null }),
      ]);
      expect(answers.map(({ status }) => status)).toEqual([200, 200]);
      expect((await listRules(ledger)).map(({ id }) => id)).toEqual([
        d,
        a,
        c,
        b,
      ]);
    });

    it('a move and the deletion of its neighbour: the second answers 422', async () => {
      const [a, , c] = [
        await simple('a'),
        await simple('b'),
        await simple('c'),
      ];
      const [deleted, moved] = await queued('User', FIXED_USER_ID, [
        () => request(ledger.server).delete(`${RULES}/${a}`),
        () => post(`${RULES}/${c}/move`, { beforeRuleId: a }),
      ]);
      expect(deleted.status).toBe(204);
      expect(moved.status).toBe(422);
      expect(moved.body).toMatchObject({ error: 'UNKNOWN_RULE' });
    });
  });

  describe('a rule and what it names', () => {
    it('a rule written before a merge is moved to the target', async () => {
      const source = await writePayee(ledger, 'ESSELUNGA SPA');
      const target = await writePayee(ledger, 'Esselunga');
      const { categoryId } = await createCategory(ledger, 'Food', 'Groceries');
      // The rule holds the list and waits for its category; the merge waits
      // for the list.
      const answers = await queued('Category', categoryId, [
        () =>
          post(RULES, {
            conditionsOp: 'ALL',
            conditions: [onPayee(source)],
            actions: [setPayee(source), setCategory(categoryId)],
          }),
        () => merge(source, target),
      ]);
      expect(answers.map(({ status }) => status)).toEqual([201, 200]);
      expect(await listRules(ledger)).toMatchObject([
        {
          conditions: [onPayee(target)],
          actions: [setPayee(target), setCategory(categoryId)],
        },
      ]);
    });

    it('a rule sent during a merge finds the payee gone', async () => {
      const source = await writePayee(ledger, 'ESSELUNGA SPA');
      const target = await writePayee(ledger, 'Esselunga');
      const rule = await simple('x');
      const [transaction] = await writeBankRows(ledger, [
        { accountId: checking, payeeId: source },
      ]);
      // The merge holds the list and waits for the transaction.
      const [merged, created, changed] = await queued(
        'Transaction',
        transaction,
        [
          () => merge(source, target),
          () => post(RULES, ruleSetting(source)),
          () => patch(`${RULES}/${rule}`, { actions: [setPayee(source)] }),
        ],
      );
      expect(merged.status).toBe(200);
      for (const res of [created, changed]) {
        expect(res.status).toBe(422);
        expect(res.body).toMatchObject({ error: 'UNKNOWN_PAYEE' });
      }
      expect(await listRules(ledger)).toMatchObject([{ id: rule }]);
    });

    it('a rule on an account written before its forced deletion loses the account', async () => {
      const deposit = await openAccount(ledger, { name: 'Deposit' });
      const { categoryId } = await createCategory(ledger, 'Food', 'Groceries');
      const answers = await queued('Category', categoryId, [
        () =>
          post(RULES, {
            conditionsOp: 'ALL',
            conditions: [
              { field: 'ACCOUNT', operator: 'IS', accountIds: [deposit] },
            ],
            actions: [setCategory(categoryId)],
          }),
        () => post(`${ACCOUNTS}/${deposit}/forced-deletion`),
      ]);
      expect(answers.map(({ status }) => status)).toEqual([201, 200]);
      expect(await listRules(ledger)).toMatchObject([
        { conditions: [{ field: 'ACCOUNT', accountIds: [] }] },
      ]);
    });
  });

  describe('a confirmation on existing transactions', () => {
    let payeeId: string;
    let categoryId: string;
    let row: string;

    // One transaction that a rule gives a payee and a category.
    beforeEach(async () => {
      payeeId = await writePayee(ledger, 'ESSELUNGA SPA');
      ({ categoryId } = await createCategory(ledger, 'Food', 'Groceries'));
      await createRule(
        ledger,
        [onText('IMPORTED_PAYEE', 'ESSELUNGA')],
        [setPayee(payeeId), setCategory(categoryId)],
      );
      [row] = await writeBankRows(ledger, [
        { accountId: checking, importedPayee: 'ESSELUNGA MILANO' },
      ]);
    });

    const written = () =>
      ledger.db.transaction.findUniqueOrThrow({ where: { id: row } });

    it('that comes first is moved by the merge that follows', async () => {
      const target = await writePayee(ledger, 'Esselunga');
      const answers = await queued('Transaction', row, [
        await confirmation(),
        () => merge(payeeId, target),
      ]);
      expect(answers.map(({ status }) => status)).toEqual([200, 200]);
      expect(await written()).toMatchObject({ payeeId: target, categoryId });
    });

    it('that comes after a merge answers 409 and writes nothing', async () => {
      const target = await writePayee(ledger, 'Esselunga');
      const [held] = await writeBankRows(ledger, [
        { accountId: checking, payeeId },
      ]);
      const [merged, confirmed] = await queued('Transaction', held, [
        () => merge(payeeId, target),
        await confirmation(),
      ]);
      expect(merged.status).toBe(200);
      expect(confirmed.status).toBe(409);
      expect(confirmed.body).toMatchObject({ error: 'PREVIEW_OUTDATED' });
      expect(await written()).toMatchObject({
        payeeId: null,
        categoryId: null,
      });
    });

    it('that comes after the deletion of the category answers 409 and writes nothing', async () => {
      const [held] = await writeBankRows(ledger, [
        { accountId: checking, categoryId },
      ]);
      const [deleted, confirmed] = await queued('Transaction', held, [
        () =>
          post(`/api/v1/categories/${categoryId}/deletion`, {
            targetCategoryId: null,
          }),
        await confirmation(),
      ]);
      expect(deleted.status).toBe(200);
      expect(confirmed.status).toBe(409);
      expect(await written()).toMatchObject({
        payeeId: null,
        categoryId: null,
      });
    });

    // The deletion of a category holds it, then changes its transactions in no
    // order of id: whoever locks those by id without the category deadlocks.
    it('waits for whoever holds the category that a transaction has now', async () => {
      const { categoryId: old } = await createCategory(ledger, 'Food', 'Old');
      await ledger.db.transaction.update({
        where: { id: row },
        data: { categoryId: old },
      });
      const [confirmed] = await queued('Category', old, [await confirmation()]);
      expect(confirmed.status).toBe(200);
      expect(await written()).toMatchObject({ payeeId, categoryId });
    });

    it('that comes after an edit answers 409 and keeps the edit', async () => {
      const [edited, confirmed] = await queued('Account', checking, [
        () => patch(`${TRANSACTIONS}/${row}`, { notes: 'mine' }),
        await confirmation(),
      ]);
      expect(edited.status).toBe(200);
      expect(confirmed.status).toBe(409);
      expect(await written()).toMatchObject({ payeeId: null, notes: 'mine' });
    });

    it('answers 409 when the transaction is deleted while it waits, 422 when it was gone before', async () => {
      const send = await confirmation();
      const [deleted, confirmed] = await queued('Account', checking, [
        () => request(ledger.server).delete(`${TRANSACTIONS}/${row}`),
        send,
      ]);
      expect(deleted.status).toBeLessThan(300);
      expect(confirmed.status).toBe(409);
      expect(confirmed.body).toMatchObject({ error: 'PREVIEW_OUTDATED' });
      const again = await send();
      expect(again.status).toBe(422);
      expect(again.body).toMatchObject({ error: 'UNKNOWN_TRANSACTION' });
    });

    it('that comes after the forced deletion of the account answers 409', async () => {
      const [deleted, confirmed] = await queued('Account', checking, [
        () => post(`${ACCOUNTS}/${checking}/forced-deletion`),
        await confirmation(),
      ]);
      expect(deleted.status).toBe(200);
      expect(confirmed.status).toBe(409);
      expect(confirmed.body).toMatchObject({ error: 'PREVIEW_OUTDATED' });
    });

    it('sent twice changes once', async () => {
      const confirm = await confirmation();
      const answers = await queued('Account', checking, [confirm, confirm]);
      expect(answers.map(({ status }) => status)).toEqual([200, 409]);
    });
  });

  it('a transaction entered by hand while the payee of a rule is deleted is created without it', async () => {
    const payeeId = await writePayee(ledger, 'Esselunga');
    await createRule(
      ledger,
      [{ field: 'AMOUNT_OUT', operator: 'GREATER_THAN', amount: 0 }],
      [setPayee(payeeId), setNotes('x')],
    );
    const [held] = await writeBankRows(ledger, [
      { accountId: checking, payeeId },
    ]);
    // The deletion holds the payee and waits for the transaction; the rules
    // that the creation read still set it.
    const [deleted, created] = await queued('Transaction', held, [
      () => post(`${PAYEES}/${payeeId}/deletion`),
      () =>
        post(TRANSACTIONS, {
          accountId: checking,
          date: '2026-11-05',
          amount: -100,
        }),
    ]);
    expect(deleted.status).toBe(200);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ payeeId: null, notes: 'x' });
  });

  it(
    'waits no longer than the lock timeout, then answers 503 and writes nothing',
    async () => {
      const rule = await simple('x');
      const other = await simple('y');
      const payeeId = await writePayee(ledger, 'Esselunga');
      await writeBankRows(ledger, [{ accountId: checking, description: 'x' }]);
      const confirm = await confirmation();
      const before = await listRules(ledger);
      const answers: [string, request.Response][] = [];
      const busy = async (code: string, sent: request.Test) => {
        answers.push([code, await send(sent)]);
      };

      await holdRowLock(
        ledger.db,
        'User',
        FIXED_USER_ID,
        () =>
          holdRowLock(
            ledger.db,
            'Account',
            checking,
            async () => {
              await Promise.all([
                busy('RULES_BUSY', post(RULES, ruleWithNotes('z'))),
                busy(
                  'RULES_BUSY',
                  patch(`${RULES}/${rule}`, { conditionsOp: 'ANY' }),
                ),
                busy(
                  'RULES_BUSY',
                  request(ledger.server).delete(`${RULES}/${rule}`),
                ),
                busy(
                  'RULES_BUSY',
                  post(`${RULES}/${other}/move`, { beforeRuleId: rule }),
                ),
                busy('PAYEE_BUSY', post(`${PAYEES}/${payeeId}/deletion`)),
                busy('ACCOUNT_BUSY', confirm()),
              ]);
            },
            ROW_LOCK_TIMEOUT_MS * 4,
          ),
        ROW_LOCK_TIMEOUT_MS * 4,
      );

      expect(answers).toHaveLength(6);
      for (const [code, res] of answers) {
        expect(res.status).toBe(503);
        expect(res.body).toMatchObject({ error: code });
        expect(res.headers['retry-after']).toBe(
          String(BUSY_RETRY_AFTER_SECONDS),
        );
      }
      expect(await listRules(ledger)).toEqual(before);
      expect(await ledger.db.transaction.count({ where: { notes: 'x' } })).toBe(
        0,
      );
    },
    ROW_LOCK_TIMEOUT_MS * 6,
  );
});
