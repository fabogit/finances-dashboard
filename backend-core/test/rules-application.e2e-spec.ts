import { Logger } from '@nestjs/common';
import request from 'supertest';
import { PREVIEW_MAX_MS } from '../src/modules/rules/rule-application.service.js';
import { MISSING_ID } from './support/ids.js';
import {
  createLedgerApp,
  LedgerApp,
  resetWithFixedUser,
} from './support/ledger.js';
import {
  APPLICATION,
  ApplicationPreviewBody,
  createRule,
  onPayee,
  onText,
  setCategory,
  setNotes,
  setPayee,
  transferTo,
  writeBankRows,
} from './support/rules.js';
import {
  ACCOUNTS,
  createCategory,
  openAccount,
  TransactionBody,
  TRANSACTIONS,
  TRANSFERS,
  writePayee,
} from './support/transactions.js';

type Change = ApplicationPreviewBody['changes'][number];

// The rules on existing transactions (documents/flows/rules-payees.md § Where
// rules run), on the real application: a preview that writes nothing, and a
// confirmation that writes what the user saw, or nothing.
describe('Rules on existing transactions (E2E)', () => {
  let ledger: LedgerApp;
  let checking: string;

  const post = (path: string, body: object) =>
    request(ledger.server).post(`${APPLICATION}${path}`).send(body);
  const preview = async (body: object = {}): Promise<ApplicationPreviewBody> =>
    (await post('/preview', { ruleIds: null, ...body }).expect(200))
      .body as ApplicationPreviewBody;
  const confirm = (changes: Change[], ruleIds: string[] | null = null) =>
    post('', {
      ruleIds,
      items: changes.map(({ transactionId, version }) => ({
        transactionId,
        version,
      })),
    });
  const patch = (id: string, body: object) =>
    request(ledger.server)
      .patch(`${TRANSACTIONS}/${id}`)
      .send(body)
      .expect(200);
  const rows = () =>
    ledger.db.transaction.findMany({
      where: { kind: 'REGULAR' },
      orderBy: { id: 'asc' },
    });
  /** `count` rows of a bank, one a day going back, so that their order is known. */
  const bankRows = (count: number, importedPayee: (i: number) => string) =>
    writeBankRows(
      ledger,
      Array.from({ length: count }, (_, i) => ({
        accountId: checking,
        importedPayee: importedPayee(i),
        date: new Date(Date.UTC(2026, 10, 9 - i)).toISOString().slice(0, 10),
      })),
    );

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

  it('RUL-6: 40 transactions change only when the user confirms', async () => {
    const ids = await bankRows(40, () => 'ESSELUNGA MILANO');
    const esselunga = await writePayee(ledger, 'Esselunga');
    const before = await rows();
    const rule = await createRule(
      ledger,
      [onText('IMPORTED_PAYEE', 'ESSELUNGA')],
      [setPayee(esselunga)],
    );
    expect(await rows()).toEqual(before);

    const page = await preview({ ruleIds: [rule.id] });
    expect(page).toEqual({
      changes: ids.map((transactionId, i) => ({
        transactionId,
        accountId: checking,
        // One a day going back from 9 November.
        date: new Date(Date.UTC(2026, 10, 9 - i)).toISOString().slice(0, 10),
        amount: -2500,
        description: null,
        importedPayee: 'ESSELUNGA MILANO',
        version: expect.any(String) as string,
        payeeId: { from: null, to: esselunga, ruleId: rule.id },
        categoryId: null,
        notes: null,
      })),
      evaluated: 40,
      nextCursor: null,
    });
    expect(await rows()).toEqual(before);

    const res = await confirm(page.changes, [rule.id]).expect(200);
    expect(res.body).toEqual({ updated: 40 });
    expect((await rows()).map((row) => row.payeeId)).toEqual(
      ids.map(() => esselunga),
    );
    // Applied once, the rule has nothing left to change.
    expect(await preview({ ruleIds: [rule.id] })).toEqual({
      changes: [],
      evaluated: 40,
      nextCursor: null,
    });
  });

  it('RUL-2, RUL-5: the first rule that sets a field wins, and each sees the payee before it', async () => {
    const esselunga = await writePayee(ledger, 'Esselunga');
    const netflix = await writePayee(ledger, 'Netflix');
    const { categoryId: big } = await createCategory(
      ledger,
      'Food',
      'Big shopping',
    );
    const { categoryId: groceries } = await createCategory(
      ledger,
      'Food',
      'Groceries',
    );
    const [large, small, series] = await writeBankRows(ledger, [
      {
        accountId: checking,
        importedPayee: 'ESSELUNGA MILANO',
        amount: -18000,
      },
      { accountId: checking, importedPayee: 'ESSELUNGA MILANO', amount: -6000 },
      { accountId: checking, importedPayee: 'NETFLIX.COM' },
    ]);
    const rename = await createRule(
      ledger,
      [onText('IMPORTED_PAYEE', 'ESSELUNGA')],
      [setPayee(esselunga)],
    );
    const second = await createRule(
      ledger,
      [
        onPayee(esselunga),
        { field: 'AMOUNT', operator: 'LESS_THAN', amount: -15000 },
      ],
      [setCategory(big)],
    );
    const third = await createRule(
      ledger,
      [onPayee(esselunga)],
      [setCategory(groceries)],
    );
    const other = await createRule(
      ledger,
      [onText('IMPORTED_PAYEE', 'NETFLIX')],
      [setPayee(netflix)],
    );

    const { changes } = await preview();
    const of = (id: string) =>
      changes.find(({ transactionId }) => transactionId === id);
    const payee = { from: null, to: esselunga, ruleId: rename.id };
    expect(of(large)).toMatchObject({
      payeeId: payee,
      categoryId: { from: null, to: big, ruleId: second.id },
    });
    expect(of(small)).toMatchObject({
      payeeId: payee,
      categoryId: { from: null, to: groceries, ruleId: third.id },
    });
    expect(of(series)).toMatchObject({
      payeeId: { from: null, to: netflix, ruleId: other.id },
      categoryId: null,
    });

    // The rules named run in the user's order, not in the order of the list.
    const some = await preview({ ruleIds: [third.id, second.id, rename.id] });
    expect(some.changes).toEqual(
      changes.filter(({ transactionId }) => transactionId !== series),
    );
  });

  it('RUL-9: tests the texts of the bank, its category among them', async () => {
    const [byText, byCategory, neither] = await writeBankRows(ledger, [
      { accountId: checking, description: 'PAGAMENTO POS ESSELUNGA MILANO' },
      { accountId: checking, bankCategory: 'Ristoranti e bar' },
      { accountId: checking },
    ]);
    await createRule(
      ledger,
      [
        onText('DESCRIPTION', 'pagamento pos', 'STARTS_WITH'),
        onText('BANK_CATEGORY', String.raw`\bbar\b`, 'MATCHES'),
        onText('IMPORTED_PAYEE', 'x', 'DOES_NOT_CONTAIN'),
      ],
      [setNotes('seen')],
      'ANY',
    );
    const { changes } = await preview();
    const changed = changes.map(({ transactionId }) => transactionId);
    expect(
      changes.find(({ transactionId }) => transactionId === byText),
    ).toMatchObject({
      description: 'PAGAMENTO POS ESSELUNGA MILANO',
      importedPayee: null,
    });
    expect(changed.toSorted()).toEqual([byText, byCategory].toSorted());
    // A transaction without the text matches no operator, not even a negative one.
    expect(changed).not.toContain(neither);
  });

  it('shows and replaces a value already set, and leaves out one that stays the same', async () => {
    const [changed, same] = await writeBankRows(ledger, [
      { accountId: checking, importedPayee: 'ESSELUNGA', notes: 'by hand' },
      { accountId: checking, importedPayee: 'ESSELUNGA', notes: 'shopping' },
    ]);
    const rule = await createRule(
      ledger,
      [onText('IMPORTED_PAYEE', 'ESSELUNGA')],
      [setNotes('shopping')],
    );
    const { changes, evaluated } = await preview();
    expect(evaluated).toBe(2);
    expect(changes).toMatchObject([
      {
        transactionId: changed,
        notes: { from: 'by hand', to: 'shopping', ruleId: rule.id },
      },
    ]);
    expect(changes.map((c) => c.transactionId)).not.toContain(same);
  });

  it('gives no category off budget, no transfer, and never touches a transfer', async () => {
    const wallet = await openAccount(ledger, {
      name: 'Pension',
      isOnBudget: false,
    });
    const { categoryId } = await createCategory(ledger, 'Food', 'Groceries');
    await writeBankRows(ledger, [{ accountId: wallet, description: 'X' }]);
    await request(ledger.server)
      .post(TRANSFERS)
      .send({
        fromAccountId: checking,
        toAccountId: wallet,
        amount: 100,
        date: '2026-11-05',
      })
      .expect(201);
    const every = { field: 'AMOUNT', operator: 'LESS_THAN', amount: 1_000_000 };
    await createRule(
      ledger,
      [every],
      [setCategory(categoryId), transferTo(checking)],
    );
    expect(await preview()).toEqual({
      changes: [],
      evaluated: 1,
      nextCursor: null,
    });
  });

  it('narrows the transactions with the filters of the search', async () => {
    const ids = await bankRows(5, () => 'ESSELUNGA');
    await createRule(
      ledger,
      [onText('IMPORTED_PAYEE', 'ESSELUNGA')],
      [setNotes('x')],
    );
    const page = await preview({
      accountIds: [checking],
      dateFrom: '2026-11-06',
      dateTo: '2026-11-08',
    });
    expect(page.evaluated).toBe(3);
    expect(page.changes.map((c) => c.transactionId)).toEqual(ids.slice(1, 4));
  });

  describe('pages', () => {
    // 600 transactions, one in five of which a rule changes: 120 changes, and
    // more transactions than one request reads.
    beforeEach(async () => {
      await writeBankRows(
        ledger,
        Array.from({ length: 600 }, (_, i) => ({
          accountId: checking,
          importedPayee: i % 5 === 3 ? 'ESSELUNGA' : 'OTHER',
          // Several a day, so that the cursor falls between equal dates.
          date: `2026-10-${String((i % 28) + 1).padStart(2, '0')}`,
        })),
      );
      await createRule(
        ledger,
        [onText('IMPORTED_PAYEE', 'ESSELUNGA')],
        [setNotes('x')],
      );
    });

    /** Every page; `between` runs after each, before the next is asked for. */
    const allPages = async (
      limit: number | undefined,
      between: (page: ApplicationPreviewBody) => Promise<void>,
    ) => {
      const pages: ApplicationPreviewBody[] = [];
      let cursor: string | undefined;
      do {
        const page = await preview({ limit, cursor });
        pages.push(page);
        await between(page);
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      return pages;
    };
    const changesOf = (pages: ApplicationPreviewBody[]) =>
      pages.flatMap((page) => page.changes);
    const nothing = () => Promise.resolve();

    it('together show every change once, in order, and read every transaction once', async () => {
      const whole = await allPages(500, nothing);
      expect(whole.map((page) => page.evaluated)).toEqual([500, 100]);
      const expected = changesOf(whole);
      expect(expected).toHaveLength(120);

      const pages = await allPages(undefined, nothing);
      expect(changesOf(pages)).toEqual(expected);
      expect(pages.every((page) => page.changes.length <= 50)).toBe(true);
      expect(pages[0].changes).toHaveLength(50);
      expect(pages.reduce((sum, page) => sum + page.evaluated, 0)).toBe(600);
    });

    it('lose nothing when each is confirmed before the next is asked for', async () => {
      await allPages(50, async ({ changes }) => {
        if (changes.length > 0) await confirm(changes).expect(200);
      });
      expect(await ledger.db.transaction.count({ where: { notes: 'x' } })).toBe(
        120,
      );
    });

    it('can be empty without being the last', async () => {
      await ledger.db.transaction.updateMany({
        where: { importedPayee: 'ESSELUNGA' },
        data: { importedPayee: 'OTHER' },
      });
      const first = await preview();
      expect(first).toMatchObject({ changes: [], evaluated: 500 });
      expect(first.nextCursor).not.toBeNull();
      expect(await preview({ cursor: first.nextCursor })).toEqual({
        changes: [],
        evaluated: 100,
        nextCursor: null,
      });
    });

    it.each([
      ['one transaction, when the time is over at once', 10_000],
      ['a few transactions, when the time is over soon', 200],
    ])(
      'can end after %s, and together still show every change once',
      async (_name, step) => {
        await ledger.db.transaction.deleteMany({
          where: { date: { gte: new Date('2026-10-03') } },
        });
        const total = (await rows()).length;
        const expected = changesOf(await allPages(500, nothing));
        // A clock that goes on by `step` ms each time it is read, so that the
        // pages do not depend on how fast this machine is.
        let now = 0;
        vi.spyOn(performance, 'now').mockImplementation(() => (now += step));
        const pages = await allPages(500, nothing);
        expect(changesOf(pages)).toEqual(expected);
        const evaluated = pages.map((page) => page.evaluated);
        expect(evaluated.reduce((sum, count) => sum + count, 0)).toBe(total);
        expect(Math.min(...evaluated)).toBeGreaterThan(0);
        if (step > PREVIEW_MAX_MS) expect(Math.max(...evaluated)).toBe(1);
        else expect(evaluated[0]).toBeGreaterThan(1);
        expect(pages.length).toBeGreaterThan(1);
      },
    );

    it('refuse a cursor that no preview gave', async () => {
      const res = await post('/preview', { ruleIds: null, cursor: 'x' });
      expect(res.status).toBe(400);
      expect((res.body as { message: string }).message).toContain('cursor: ');
    });
  });

  describe('confirmation', () => {
    let ids: string[];
    let rule: string;
    let esselunga: string;
    let groceries: string;

    beforeEach(async () => {
      ids = await bankRows(3, () => 'ESSELUNGA');
      esselunga = await writePayee(ledger, 'Esselunga');
      ({ categoryId: groceries } = await createCategory(
        ledger,
        'Food',
        'Groceries',
      ));
      ({ id: rule } = await createRule(
        ledger,
        [onText('IMPORTED_PAYEE', 'ESSELUNGA')],
        [setPayee(esselunga), setCategory(groceries), setNotes('x')],
      ));
    });

    it('changes only the transactions it names', async () => {
      const { changes } = await preview();
      await confirm([changes[1]]).expect(200);
      expect(
        (await rows()).filter((row) => row.notes === 'x').map(({ id }) => id),
      ).toEqual([ids[1]]);
    });

    it('is taken whole at its largest: 500 transactions', async () => {
      await writeBankRows(
        ledger,
        Array.from({ length: 497 }, () => ({
          accountId: checking,
          importedPayee: 'ESSELUNGA',
        })),
      );
      const { changes, nextCursor } = await preview({ limit: 500 });
      expect(changes).toHaveLength(500);
      expect(nextCursor).toBeNull();
      const res = await confirm(changes).expect(200);
      expect(res.body).toEqual({ updated: 500 });
    });

    it('works on a closed account (D-115)', async () => {
      await writeBankRows(ledger, [
        { accountId: checking, amount: 7500, importedPayee: 'REFUND' },
      ]);
      await request(ledger.server)
        .post(`${ACCOUNTS}/${checking}/close`)
        .send({})
        .expect(200);
      const { changes } = await preview();
      expect(changes).toHaveLength(3);
      await confirm(changes).expect(200);
    });

    it.each<[string, () => Promise<unknown>]>([
      ['a transaction was edited', () => patch(ids[1], { notes: 'mine' })],
      [
        'a transaction already has the values',
        async () => confirm([(await preview()).changes[1]]).expect(200),
      ],
      [
        'the rule sets something else',
        () =>
          request(ledger.server)
            .patch(`/api/v1/rules/${rule}`)
            .send({ actions: [setNotes('y')] })
            .expect(200),
      ],
      [
        'a rule before it sets the field',
        async () => {
          const first = await createRule(
            ledger,
            [onText('IMPORTED_PAYEE', 'ESSELUNGA')],
            [setNotes('first')],
          );
          await request(ledger.server)
            .post(`/api/v1/rules/${first.id}/move`)
            .send({ beforeRuleId: rule })
            .expect(200);
        },
      ],
      [
        'the payee was deleted',
        () =>
          request(ledger.server)
            .post(`/api/v1/payees/${esselunga}/deletion`)
            .expect(200),
      ],
    ])(
      'answers 409 PREVIEW_OUTDATED and writes nothing when %s',
      async (_name, meanwhile) => {
        const { changes } = await preview();
        await meanwhile();
        const before = await rows();
        const res = await confirm(changes).expect(409);
        expect(res.body).toMatchObject({ error: 'PREVIEW_OUTDATED' });
        expect(JSON.stringify(res.body)).not.toMatch(/ESSELUNGA|Esselunga/);
        expect(await rows()).toEqual(before);
      },
    );

    it('answers 409 when a transaction became a side of a transfer', async () => {
      const { changes } = await preview();
      const savings = await openAccount(ledger, { name: 'Savings' });
      const [other] = await writeBankRows(ledger, [
        { accountId: savings, amount: 2500, date: '2026-11-08' },
      ]);
      await request(ledger.server)
        .post(`${TRANSFERS}/links`)
        .send({ transactionIds: [ids[1], other] })
        .expect(200);
      const res = await confirm(changes).expect(409);
      expect(res.body).toMatchObject({ error: 'PREVIEW_OUTDATED' });
      expect(await ledger.db.transaction.count({ where: { notes: 'x' } })).toBe(
        0,
      );
    });

    it('answers 422 to a rule or a transaction that does not exist', async () => {
      const { changes } = await preview();
      for (const [res, error, path] of [
        [
          await post('/preview', { ruleIds: [rule, MISSING_ID] }),
          'UNKNOWN_RULE',
          'ruleIds.1',
        ],
        [await confirm(changes, [MISSING_ID]), 'UNKNOWN_RULE', 'ruleIds.0'],
        [
          await confirm([
            changes[0],
            { ...changes[1], transactionId: MISSING_ID },
          ]),
          'UNKNOWN_TRANSACTION',
          'items.1.transactionId',
        ],
      ] as const) {
        expect(res.status).toBe(422);
        expect(res.body).toMatchObject({
          error,
          message: expect.stringContaining(`${path}: `) as string,
        });
      }
    });

    it('refuses with 400 a request that is not whole', async () => {
      const { changes } = await preview();
      const [item] = changes;
      for (const [res, path] of [
        [await confirm([]), 'items: '],
        [await confirm([item, item]), 'items: '],
        [await confirm([{ ...item, version: 'x' }]), 'items.0.version: '],
        [await post('', { items: [item] }), 'ruleIds: '],
        [await post('/preview', {}), 'ruleIds: '],
        [await post('/preview', { ruleIds: [] }), 'ruleIds: '],
        [await post('/preview', { ruleIds: [rule, rule] }), 'ruleIds: '],
        [await post('/preview', { ruleIds: null, limit: 501 }), 'limit: '],
      ] as const) {
        expect(res.status).toBe(400);
        expect((res.body as { message: string }).message).toContain(path);
      }
    });
  });

  it('lets other requests run while slow rules read many transactions', async () => {
    // Expressions written to be slow: each keeps many ways open to match, on
    // texts with no digit, so it reads each to the end. There are far more than
    // a page has time for, so that it lasts PREVIEW_MAX_MS on any machine.
    const slow = (rule: number, i: number) =>
      `(?:[AEIOU].{${40 + i}}|[LMN].{${50 + i}}| .{${80 + rule}})*[0-9]`;
    const letters = 'abcdefghilmnopqrstuvz ';
    const text = (row: number) =>
      Array.from(
        { length: 500 },
        (_, i) => letters[(i * i + row * (i + 7)) % letters.length],
      ).join('');
    await writeBankRows(
      ledger,
      Array.from({ length: 500 }, (_, row) => ({
        accountId: checking,
        description: text(row),
      })),
    );
    for (let rule = 0; rule < 5; rule++) {
      await createRule(
        ledger,
        Array.from({ length: 20 }, (_, i) =>
          onText('DESCRIPTION', slow(rule, i), 'MATCHES'),
        ),
        [setNotes('x')],
        'ANY',
      );
    }
    const started = performance.now();
    let took = 0;
    const long = preview().then((page) => {
      took = performance.now() - started;
      return page;
    });
    // One after the other while the preview runs: none waits for all of it.
    let slowest = 0;
    while (took === 0) {
      const asked = performance.now();
      await request(ledger.server).get('/api/v1/rules').expect(200);
      slowest = Math.max(slowest, performance.now() - asked);
    }
    const page = await long;
    expect(page.changes).toEqual([]);
    expect(page.evaluated).toBeGreaterThan(0);
    // The time ended the page: otherwise the rules were not slow, and this
    // proves nothing.
    expect(page.nextCursor).not.toBeNull();
    expect(took).toBeGreaterThanOrEqual(PREVIEW_MAX_MS);
    expect(slowest).toBeLessThan(took / 2);
  }, 30_000);

  describe('RUL-10: a transaction entered by hand', () => {
    const create = async (body: object): Promise<TransactionBody> =>
      (
        await request(ledger.server)
          .post(TRANSACTIONS)
          .send({
            accountId: checking,
            date: '2026-11-05',
            amount: -2500,
            ...body,
          })
          .expect(201)
      ).body as TransactionBody;
    let esselunga: string;
    let groceries: string;

    beforeEach(async () => {
      esselunga = await writePayee(ledger, 'Esselunga');
      ({ categoryId: groceries } = await createCategory(
        ledger,
        'Food',
        'Groceries',
      ));
      await createRule(ledger, [onPayee(esselunga)], [setCategory(groceries)]);
      await createRule(
        ledger,
        [onPayee(esselunga)],
        [setNotes('Weekly shopping')],
      );
    });

    it('gets only the fields left out, and an edit runs no rule', async () => {
      const { categoryId: utilities } = await createCategory(
        ledger,
        'Home',
        'Utilities',
      );
      const created = await create({
        payeeId: esselunga,
        categoryId: utilities,
      });
      expect(created).toMatchObject({
        payeeId: esselunga,
        categoryId: utilities,
        notes: 'Weekly shopping',
      });

      const bar = await writePayee(ledger, 'Bar Centrale');
      await createRule(
        ledger,
        [onPayee(bar)],
        [setCategory(groceries), setNotes('Breakfast')],
      );
      const edited = await patch(created.id, { payeeId: bar });
      expect(edited.body).toMatchObject({
        payeeId: bar,
        categoryId: utilities,
        notes: 'Weekly shopping',
      });
    });

    it('gets every field when the user leaves them out', async () => {
      await createRule(
        ledger,
        [{ field: 'AMOUNT_OUT', operator: 'IS', amount: 999 }],
        [setPayee(esselunga)],
      );
      expect(await create({ amount: -999 })).toMatchObject({
        payeeId: esselunga,
        // The rules on the payee come before the one that sets it.
        categoryId: null,
        notes: null,
      });
      expect(await create({ payeeId: esselunga })).toMatchObject({
        categoryId: groceries,
        notes: 'Weekly shopping',
      });
    });

    it('gets no category off budget, and stays regular with a transfer rule', async () => {
      const pension = await openAccount(ledger, {
        name: 'Pension',
        isOnBudget: false,
      });
      await createRule(ledger, [onPayee(esselunga)], [transferTo(pension)]);
      expect(
        await create({ accountId: pension, payeeId: esselunga }),
      ).toMatchObject({
        kind: 'REGULAR',
        categoryId: null,
        notes: 'Weekly shopping',
        transferId: null,
      });
    });
  });
});
