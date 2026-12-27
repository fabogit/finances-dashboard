import { Logger } from '@nestjs/common';
import request from 'supertest';
import {
  createLedgerApp,
  LedgerApp,
  resetWithFixedUser,
} from './support/ledger.js';
import {
  ACCOUNTS,
  createCategory,
  ErrorBody,
  openAccount,
  TransactionBody,
  TRANSACTIONS,
  TransferBody,
  TRANSFERS,
  writePayee,
} from './support/transactions.js';
import { createTemplateOf, TEMPLATES } from './support/import-templates.js';
import { PAYEES } from './support/payees.js';
import {
  APPLICATION,
  ApplicationPreviewBody,
  onPayee,
  RuleBody,
  RULES,
  setCategory,
  setPayee,
  transferTo,
} from './support/rules.js';
import { MISSING_ID } from './support/ids.js';

const CATEGORIES = '/api/v1/categories';
const GROUPS = '/api/v1/category-groups';
const DATE = '2026-10-05';

const upper = (id: string): string => id.toUpperCase();

// A UUID is the same in either case, and the database answers it in lower
// case: a request may write it in upper case wherever it takes one, in the
// path, in a field or in a list, and the answer has it in lower case.
describe('Ids in upper case (E2E)', () => {
  let ledger: LedgerApp;
  let checking: string;
  let deposit: string;
  let brokerage: string;
  let groupId: string;
  let categoryId: string;
  let payeeId: string;

  const get = (url: string, query: object = {}) =>
    request(ledger.server).get(url).query(query);
  const post = (url: string, body: object = {}) =>
    request(ledger.server).post(url).send(body);
  const patch = (url: string, body: object) =>
    request(ledger.server).patch(url).send(body);

  /** A REGULAR transaction of Checking, uncategorised unless told otherwise. */
  const regular = async (body: object = {}): Promise<string> =>
    (
      (
        await post(TRANSACTIONS, {
          accountId: checking,
          date: DATE,
          amount: -5000,
          ...body,
        }).expect(201)
      ).body as TransactionBody
    ).id;

  const codeOf = (res: request.Response) => (res.body as ErrorBody).error;

  beforeAll(async () => {
    ledger = await createLedgerApp(new Date('2026-11-10T12:00:00.000Z'));
  });

  beforeEach(async () => {
    await resetWithFixedUser(ledger.db);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    checking = await openAccount(ledger, { name: 'Checking' });
    deposit = await openAccount(ledger, { name: 'Deposit' });
    brokerage = await openAccount(ledger, {
      name: 'Brokerage',
      isOnBudget: false,
    });
    ({ groupId, categoryId } = await createCategory(ledger, 'Food', 'Bakery'));
    payeeId = await writePayee(ledger, 'Coop');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await ledger.app.close();
    await ledger.db.$disconnect();
  });

  describe('accounts', () => {
    it.each([
      ['GET /accounts/:id', '', undefined],
      ['GET /accounts/:id/balance', '/balance', undefined],
      ['GET /accounts/:id/balance-history', '/balance-history', undefined],
      [
        'POST /accounts/:id/balance-adjustments/preview',
        '/balance-adjustments/preview',
        { balance: 100, date: DATE },
      ],
      [
        'POST /accounts/:id/forced-deletion/preview',
        '/forced-deletion/preview',
        {},
      ],
    ])('%s answers as for the lower case', async (_, path, body) => {
      const read = (id: string) =>
        body === undefined
          ? get(`${ACCOUNTS}/${id}${path}`)
          : post(`${ACCOUNTS}/${id}${path}`, body);
      const lower = await read(checking).expect(200);

      const res = await read(upper(checking)).expect(200);

      expect(res.body).toEqual(lower.body);
    });

    it('PATCH /accounts/:id and its starting balance', async () => {
      const url = `${ACCOUNTS}/${upper(checking)}`;

      const renamed = await patch(url, { name: 'Main' }).expect(200);
      const moved = await patch(`${url}/starting-balance`, {
        amount: 700,
      }).expect(200);

      expect(renamed.body).toMatchObject({ id: checking, name: 'Main' });
      expect(moved.body).toMatchObject({
        id: checking,
        startingBalance: { amount: 700 },
      });
    });

    it('POST /accounts/:id/balance-adjustments', async () => {
      const res = await post(
        `${ACCOUNTS}/${upper(checking)}/balance-adjustments`,
        { balance: 100, date: DATE },
      ).expect(200);

      expect(res.body).toMatchObject({
        accountId: checking,
        adjustment: { amount: 100 },
      });
    });

    it('POST /accounts/:id/close, with the other account and the category, then reopen', async () => {
      await regular();
      const url = `${ACCOUNTS}/${upper(checking)}`;

      const closed = await post(`${url}/close`, {
        transferAccountId: upper(brokerage),
        categoryId: upper(categoryId),
      }).expect(200);
      const reopened = await post(`${url}/reopen`).expect(200);

      expect(closed.body).toMatchObject({
        account: { id: checking, closedAt: '2026-11-10' },
        closingTransfer: {
          from: { accountId: brokerage, categoryId: null },
          to: { accountId: checking, categoryId },
        },
      });
      expect(reopened.body).toMatchObject({ id: checking, closedAt: null });
    });

    it('POST /accounts/:id/close refuses the account itself, in either case', async () => {
      for (const [id, target] of [
        [checking, upper(checking)],
        [upper(checking), checking],
      ]) {
        const res = await post(`${ACCOUNTS}/${id}/close`, {
          transferAccountId: target,
        }).expect(422);
        expect(codeOf(res)).toBe('TRANSFER_SAME_ACCOUNT');
      }
    });

    it('POST /accounts/:id/close tells the missing account of the path from that of the body', async () => {
      const missing = upper(MISSING_ID);

      const path = await post(`${ACCOUNTS}/${missing}/close`, {
        transferAccountId: deposit,
      });
      const body = await post(`${ACCOUNTS}/${checking}/close`, {
        transferAccountId: missing,
      });

      expect([path.status, codeOf(path)]).toEqual([404, 'ACCOUNT_NOT_FOUND']);
      expect([body.status, codeOf(body)]).toEqual([422, 'UNKNOWN_ACCOUNT']);
    });

    it('DELETE /accounts/:id and POST /accounts/:id/forced-deletion', async () => {
      await post(TRANSFERS, {
        fromAccountId: checking,
        toAccountId: deposit,
        amount: 100,
        date: DATE,
      }).expect(201);

      await request(ledger.server)
        .delete(`${ACCOUNTS}/${upper(brokerage)}`)
        .expect(204);
      const forced = await post(
        `${ACCOUNTS}/${upper(checking)}/forced-deletion`,
      ).expect(200);

      expect(forced.body).toMatchObject({ counterpartAccountIds: [deposit] });
      const left = await ledger.db.account.findMany({ select: { id: true } });
      expect(left).toEqual([{ id: deposit }]);
    });
  });

  describe('transactions', () => {
    it('POST /transactions, then GET, PATCH and DELETE /transactions/:id', async () => {
      const created = (
        await post(TRANSACTIONS, {
          accountId: upper(checking),
          date: DATE,
          amount: -5000,
          categoryId: upper(categoryId),
          payeeId: upper(payeeId),
        }).expect(201)
      ).body as TransactionBody;
      expect(created).toMatchObject({
        accountId: checking,
        categoryId,
        payeeId,
      });
      const url = `${TRANSACTIONS}/${upper(created.id)}`;

      expect((await get(url).expect(200)).body).toEqual(created);
      await patch(url, { categoryId: null, payeeId: null }).expect(200);
      const edited = await patch(url, {
        categoryId: upper(categoryId),
        payeeId: upper(payeeId),
      }).expect(200);
      expect(edited.body).toMatchObject({
        id: created.id,
        categoryId,
        payeeId,
      });
      await request(ledger.server).delete(url).expect(204);
      await get(url).expect(404);
    });

    it('POST /transactions/search, in the lists of accounts, categories and payees', async () => {
      const id = await regular({ categoryId, payeeId });
      await regular();
      await regular({ accountId: deposit });

      for (const filter of [
        { categoryIds: [upper(categoryId)] },
        { payeeIds: [upper(payeeId)] },
        { accountIds: [upper(checking)], categoryIds: [upper(categoryId)] },
      ]) {
        const res = await post(`${TRANSACTIONS}/search`, filter).expect(200);
        const { items } = res.body as { items: TransactionBody[] };
        expect(items.map((item) => item.id)).toEqual([id]);
      }
    });
  });

  describe('payees', () => {
    it('POST and PATCH /payees, with the default category', async () => {
      const created = await post(PAYEES, {
        name: 'Esselunga',
        defaultCategoryId: upper(categoryId),
      }).expect(201);
      expect(created.body).toMatchObject({ defaultCategoryId: categoryId });

      const changed = await patch(`${PAYEES}/${upper(payeeId)}`, {
        defaultCategoryId: upper(categoryId),
      }).expect(200);
      expect(changed.body).toMatchObject({
        id: payeeId,
        defaultCategoryId: categoryId,
      });
    });

    it('POST /payees/:id/merge recognises the payee itself and its target', async () => {
      const source = await writePayee(ledger, 'COOP SPA');
      const url = `${PAYEES}/${upper(source)}/merge`;

      const self = await post(url, { targetPayeeId: source }).expect(422);
      expect(codeOf(self)).toBe('MERGE_TARGET_IS_SELF');
      const merged = await post(url, { targetPayeeId: upper(payeeId) }).expect(
        200,
      );
      expect(merged.body).toMatchObject({
        payeeId: source,
        targetPayeeId: payeeId,
      });
    });

    it('POST /payees/:id/deletion', async () => {
      const res = await post(`${PAYEES}/${upper(payeeId)}/deletion`).expect(
        200,
      );
      expect(res.body).toMatchObject({ payeeId });
    });
  });

  describe('import templates', () => {
    it('POST, PATCH and DELETE /import-templates, and the default of an account', async () => {
      const { id } = await createTemplateOf(ledger, {
        categoryMappings: [
          { bankCategory: 'Bar', categoryId: upper(categoryId) },
        ],
      });
      const url = `${TEMPLATES}/${upper(id)}`;

      const mapped = await patch(url, {
        categoryMappings: [
          { bankCategory: 'Pub', categoryId: upper(categoryId) },
        ],
      }).expect(200);
      expect(mapped.body).toMatchObject({
        id,
        categoryMappings: [{ bankCategory: 'Pub', categoryId }],
      });

      const account = await patch(`${ACCOUNTS}/${upper(checking)}`, {
        defaultImportTemplateId: upper(id),
      }).expect(200);
      expect(account.body).toMatchObject({ defaultImportTemplateId: id });

      await request(ledger.server).delete(url).expect(204);
    });
  });

  describe('rules', () => {
    /** A rule that names a payee, an account and a category in upper case. */
    const rule = () =>
      post(RULES, {
        conditionsOp: 'ALL',
        conditions: [
          onPayee([upper(payeeId)], 'ONE_OF'),
          { field: 'ACCOUNT', operator: 'IS', accountIds: [upper(checking)] },
        ],
        actions: [setCategory(upper(categoryId)), transferTo(upper(deposit))],
      }).expect(201);

    it('POST, PATCH, move and DELETE /rules', async () => {
      const { body } = (await rule()) as { body: RuleBody };
      expect(body).toMatchObject({
        conditions: [onPayee([payeeId], 'ONE_OF'), { accountIds: [checking] }],
        actions: [setCategory(categoryId), transferTo(deposit)],
      });
      const url = `${RULES}/${upper(body.id)}`;
      const actions = [setPayee(upper(payeeId))];
      const changed = await patch(url, { actions }).expect(200);
      expect(changed.body).toMatchObject({ actions: [setPayee(payeeId)] });

      const { body: second } = (await rule()) as { body: RuleBody };
      const moved = await post(`${RULES}/${upper(second.id)}/move`, {
        beforeRuleId: upper(body.id),
      }).expect(200);
      expect((moved.body as RuleBody[]).map(({ id }) => id)).toEqual([
        second.id,
        body.id,
      ]);
      await request(ledger.server).delete(url).expect(204);
    });

    it('refuses the same payee twice, in the two cases', async () => {
      const res = await post(RULES, {
        conditionsOp: 'ALL',
        conditions: [onPayee([payeeId, upper(payeeId)], 'ONE_OF')],
        actions: [setCategory(categoryId)],
      }).expect(400);
      expect((res.body as ErrorBody).message).toContain('payeeIds: ');
    });

    it('POST /rules/application, with the rules and the transactions', async () => {
      const transactionId = await regular({ payeeId });
      const { body } = (await rule()) as { body: RuleBody };
      const ruleIds = [upper(body.id)];
      const { changes } = (
        await post(`${APPLICATION}/preview`, {
          ruleIds,
          accountIds: [upper(checking)],
        }).expect(200)
      ).body as ApplicationPreviewBody;
      expect(changes).toMatchObject([{ transactionId }]);
      await post(APPLICATION, {
        ruleIds,
        items: [
          { transactionId: upper(transactionId), version: changes[0].version },
        ],
      }).expect(200);
    });
  });

  describe('transfers', () => {
    it('POST /transfers', async () => {
      const res = await post(TRANSFERS, {
        fromAccountId: upper(checking),
        toAccountId: upper(brokerage),
        amount: 100,
        date: DATE,
        categoryId: upper(categoryId),
      }).expect(201);

      expect(res.body).toMatchObject({
        from: { accountId: checking, categoryId },
        to: { accountId: brokerage, categoryId: null },
      });
    });

    it('POST /transfers refuses one account in two cases, and names the missing one', async () => {
      const body = { amount: 100, date: DATE };
      const missing = upper(MISSING_ID);

      const same = await post(TRANSFERS, {
        ...body,
        fromAccountId: checking,
        toAccountId: upper(checking),
      }).expect(422);
      const from = await post(TRANSFERS, {
        ...body,
        fromAccountId: missing,
        toAccountId: checking,
      }).expect(422);
      const to = await post(TRANSFERS, {
        ...body,
        fromAccountId: checking,
        toAccountId: missing,
      }).expect(422);

      expect(codeOf(same)).toBe('TRANSFER_SAME_ACCOUNT');
      expect((from.body as ErrorBody).message).toMatch(/^fromAccountId: /);
      expect((to.body as ErrorBody).message).toMatch(/^toAccountId: /);
    });

    it('POST /transfers/from-transaction', async () => {
      const id = await regular();

      const same = await post(`${TRANSFERS}/from-transaction`, {
        transactionId: upper(id),
        accountId: upper(checking),
      }).expect(422);
      const missing = await post(`${TRANSFERS}/from-transaction`, {
        transactionId: upper(id),
        accountId: upper(MISSING_ID),
      }).expect(422);
      const res = await post(`${TRANSFERS}/from-transaction`, {
        transactionId: upper(id),
        accountId: upper(brokerage),
        categoryId: upper(categoryId),
      }).expect(201);

      expect(codeOf(same)).toBe('TRANSFER_SAME_ACCOUNT');
      expect(codeOf(missing)).toBe('UNKNOWN_ACCOUNT');
      expect(res.body).toMatchObject({
        from: { id, accountId: checking, categoryId },
        to: { accountId: brokerage },
      });
    });

    it('POST /transfers/links', async () => {
      const out = await regular();
      const into = await regular({ accountId: deposit, amount: 5000 });

      const res = await post(`${TRANSFERS}/links`, {
        transactionIds: [upper(out), upper(into)],
      }).expect(200);

      const { from, to } = res.body as TransferBody;
      expect([from.id, to.id]).toEqual([out, into]);
    });
  });

  describe('categories', () => {
    it('POST /categories and PATCH /categories/:id, with the group', async () => {
      const other = await createCategory(ledger, 'Home', 'Rent');

      const created = await post(CATEGORIES, {
        groupId: upper(groupId),
        name: 'Butcher',
      }).expect(201);
      const moved = await patch(`${CATEGORIES}/${upper(categoryId)}`, {
        groupId: upper(other.groupId),
      }).expect(200);

      expect(created.body).toMatchObject({ groupId });
      expect(moved.body).toMatchObject({
        id: categoryId,
        groupId: other.groupId,
      });
    });

    it('PATCH /category-groups/:id', async () => {
      const res = await patch(`${GROUPS}/${upper(groupId)}`, {
        name: 'Groceries',
      }).expect(200);

      expect(res.body).toMatchObject({ id: groupId, name: 'Groceries' });
    });

    it.each(['/deletion/preview', '/deletion'])(
      'POST %s of a category and of a group, with the target',
      async (path) => {
        const target = (await createCategory(ledger, 'Home', 'Other'))
          .categoryId;
        const body = { targetCategoryId: upper(target) };

        const category = await post(
          `${CATEGORIES}/${upper(categoryId)}${path}`,
          body,
        ).expect(200);
        const group = await post(
          `${GROUPS}/${upper(groupId)}${path}`,
          body,
        ).expect(200);

        expect(category.body).toMatchObject({
          categoryId,
          targetCategoryId: target,
        });
        expect(group.body).toMatchObject({ groupId, targetCategoryId: target });
      },
    );
  });
});
