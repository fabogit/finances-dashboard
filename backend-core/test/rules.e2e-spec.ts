import { Logger } from '@nestjs/common';
import request from 'supertest';
import { MISSING_ID, testId } from './support/ids.js';
import {
  createLedgerApp,
  LedgerApp,
  resetWithFixedUser,
} from './support/ledger.js';
import { PAYEES } from './support/payees.js';
import {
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
} from './support/rules.js';
import {
  ACCOUNTS,
  createCategory,
  openAccount,
  writePayee,
} from './support/transactions.js';

// The rules of the user (documents/flows/rules-payees.md § Rules), on the real
// application: what a request may write, and what is read back.
describe('Rules (E2E)', () => {
  let ledger: LedgerApp;

  const post = (body: object) => request(ledger.server).post(RULES).send(body);
  const patch = (id: string, body: object) =>
    request(ledger.server).patch(`${RULES}/${id}`).send(body);
  const move = (id: string, beforeRuleId: string | null) =>
    request(ledger.server).post(`${RULES}/${id}/move`).send({ beforeRuleId });
  const deletePayee = (id: string) =>
    request(ledger.server).post(`${PAYEES}/${id}/deletion`).expect(200);

  /** A rule with one condition on the description and one on the notes. */
  const simple = (text: string) =>
    createRule(ledger, [onText('DESCRIPTION', text)], [setNotes(text)]);
  const withCondition = (condition: RulePart) => ({
    conditionsOp: 'ALL',
    conditions: [condition],
    actions: [setNotes('x')],
  });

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

  describe('create and read', () => {
    it('answers a rule with every kind of condition and action as it was sent', async () => {
      const accountId = await openAccount(ledger, { name: 'Checking' });
      const payeeId = await writePayee(ledger, 'Esselunga');
      const { categoryId } = await createCategory(ledger, 'Food', 'Groceries');
      const conditions = [
        onText('DESCRIPTION', 'PAGAMENTO POS ', 'STARTS_WITH'),
        onText('IMPORTED_PAYEE', String.raw`^ESSELUNGA\b`, 'MATCHES'),
        {
          field: 'BANK_CATEGORY',
          operator: 'NOT_ONE_OF',
          values: ['Bar', 'Altro'],
        },
        onPayee(payeeId, 'IS_NOT'),
        { field: 'ACCOUNT', operator: 'ONE_OF', accountIds: [accountId] },
        {
          field: 'AMOUNT',
          operator: 'IS_BETWEEN',
          amount: -15000,
          amountTo: -100,
        },
        { field: 'AMOUNT_OUT', operator: 'GREATER_THAN', amount: 0 },
        { field: 'DATE', operator: 'AFTER', date: '2026-01-31' },
      ];
      const actions = [
        setPayee(payeeId),
        setCategory(categoryId),
        setNotes('Weekly shopping'),
        transferTo(accountId),
      ];
      const rule = await createRule(ledger, conditions, actions, 'ANY');

      expect(rule).toEqual({
        id: expect.any(String) as string,
        position: 1,
        conditionsOp: 'ANY',
        conditions,
        actions,
        createdAt: expect.any(String) as string,
        updatedAt: expect.any(String) as string,
      });
      expect(await listRules(ledger)).toEqual([rule]);
    });

    it('answers the actions by type, whatever their order in the request', async () => {
      const payeeId = await writePayee(ledger, 'Esselunga');
      const rule = await createRule(
        ledger,
        [onText('DESCRIPTION', 'x')],
        [setNotes('x'), setPayee(payeeId)],
      );
      expect(rule.actions).toEqual([setPayee(payeeId), setNotes('x')]);
    });

    it('adds each rule after the last one', async () => {
      const ids = [];
      for (const text of ['a', 'b', 'c']) ids.push((await simple(text)).id);
      expect((await listRules(ledger)).map((rule) => rule.id)).toEqual(ids);
    });

    it('accepts the largest rule: 100 texts of 200 characters of three bytes', async () => {
      const values = Array.from({ length: 100 }, (_, i) =>
        `${i}`.padEnd(200, '€'),
      );
      const rule = await createRule(
        ledger,
        [{ field: 'DESCRIPTION', operator: 'NOT_ONE_OF', values }],
        [setNotes('x')],
      );
      expect(rule.conditions[0].values).toEqual(values);
    });

    it('accepts a closed account in a condition and in an action', async () => {
      const accountId = await openAccount(ledger, { name: 'Deposit' });
      await request(ledger.server)
        .post(`${ACCOUNTS}/${accountId}/close`)
        .send({})
        .expect(200);
      await createRule(
        ledger,
        [{ field: 'ACCOUNT', operator: 'IS', accountIds: [accountId] }],
        [transferTo(accountId)],
      );
    });
  });

  describe('refused with 400, on the path of the field, and nothing written', () => {
    const texts = (count: number) =>
      Array.from({ length: count }, (_, i) => `text ${i}`);

    it.each<[string, object, string]>([
      [
        'RUL-9: a regular expression that is not valid',
        withCondition(onText('DESCRIPTION', 'ESSELUNGA(', 'MATCHES')),
        'conditions.0.values.0: ',
      ],
      [
        'an expression that is not linear',
        withCondition(onText('DESCRIPTION', '(?=SECRET)', 'MATCHES')),
        'conditions.0.values.0: ',
      ],
      [
        'an empty list of texts',
        withCondition({ ...onText('DESCRIPTION', ''), values: [] }),
        'conditions.0.values: ',
      ],
      [
        'an empty list for a regular expression',
        withCondition({
          field: 'DESCRIPTION',
          operator: 'MATCHES',
          values: [],
        }),
        'conditions.0.values: ',
      ],
      [
        'an expression too large once compiled',
        withCondition(onText('DESCRIPTION', '(S{100}){9}', 'MATCHES')),
        'conditions.0.values.0: not a regular expression that rules accept: its repetitions make it too large',
      ],
      [
        'no condition',
        { ...withCondition({}), conditions: [] },
        'conditions: ',
      ],
      [
        'no action',
        { ...withCondition(onText('DESCRIPTION', 'x')), actions: [] },
        'actions: ',
      ],
      [
        'two actions of a type',
        {
          ...withCondition(onText('DESCRIPTION', 'x')),
          actions: [setNotes('a'), setNotes('b')],
        },
        'actions: ',
      ],
      [
        'more than 20 conditions',
        {
          ...withCondition({}),
          conditions: Array.from({ length: 21 }, () =>
            onText('DESCRIPTION', 'x'),
          ),
        },
        'conditions: ',
      ],
      [
        'more than 100 values in the whole rule',
        {
          ...withCondition({}),
          conditions: [51, 50].map((count) => ({
            field: 'DESCRIPTION',
            operator: 'ONE_OF',
            values: texts(count),
          })),
        },
        'conditions: ',
      ],
      [
        'two texts with "is"',
        withCondition({
          field: 'DESCRIPTION',
          operator: 'IS',
          values: ['a', 'b'],
        }),
        'conditions.0.values: ',
      ],
      [
        'two payees with "is"',
        withCondition(onPayee([testId('one'), testId('two')])),
        'conditions.0.payeeIds: ',
      ],
      [
        'a payee twice',
        withCondition(onPayee([testId('one'), testId('one')], 'ONE_OF')),
        'conditions.0.payeeIds: ',
      ],
      [
        'a text operator on a payee',
        withCondition({ ...onPayee(testId('one')), operator: 'CONTAINS' }),
        'conditions.0.operator: ',
      ],
      [
        'a text longer than 200 characters',
        withCondition(onText('DESCRIPTION', 'x'.repeat(201))),
        'conditions.0.values.0: ',
      ],
      [
        'a text of spaces',
        withCondition(onText('DESCRIPTION', '   ')),
        'conditions.0.values.0: ',
      ],
      [
        'a range upside down',
        withCondition({
          field: 'AMOUNT',
          operator: 'IS_BETWEEN',
          amount: 2,
          amountTo: 1,
        }),
        'conditions.0.amountTo: ',
      ],
      [
        'a negative amount on money out',
        withCondition({ field: 'AMOUNT_OUT', operator: 'IS', amount: -1 }),
        'conditions.0.amount: ',
      ],
      [
        'a date that does not exist',
        withCondition({ field: 'DATE', operator: 'IS', date: '2026-02-30' }),
        'conditions.0.date: ',
      ],
    ])('%s', async (_name, body, path) => {
      const res = await post(body).expect(400);
      const { message } = res.body as { message: string };
      expect(message).toContain(path);
      expect(await listRules(ledger)).toEqual([]);
    });

    it('never puts the expression or a text in the message or in the log', async () => {
      const warn = vi
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      for (const condition of [
        onText('DESCRIPTION', 'SECRET(', 'MATCHES'),
        onText('DESCRIPTION', '(?<=SECRET)x', 'MATCHES'),
        onText('DESCRIPTION', String.raw`\p{SECRET}`, 'MATCHES'),
        onText('DESCRIPTION', `SECRET${'x'.repeat(200)}`),
        { ...onText('DESCRIPTION', 'SECRET', 'SECRET') },
      ]) {
        const res = await post(withCondition(condition)).expect(400);
        expect(JSON.stringify(res.body)).not.toContain('SECRET');
      }
      expect(warn).toHaveBeenCalled();
      expect(JSON.stringify(warn.mock.calls)).not.toContain('SECRET');
    });
  });

  it.each<[string, RulePart[], RulePart[], string]>([
    ['UNKNOWN_PAYEE', [onPayee(MISSING_ID)], [], 'conditions.0.payeeIds.0'],
    [
      'UNKNOWN_ACCOUNT',
      [{ field: 'ACCOUNT', operator: 'IS', accountIds: [MISSING_ID] }],
      [],
      'conditions.0.accountIds.0',
    ],
    ['UNKNOWN_PAYEE', [], [setPayee(MISSING_ID)], 'actions.0.payeeId'],
    ['UNKNOWN_CATEGORY', [], [setCategory(MISSING_ID)], 'actions.0.categoryId'],
    ['UNKNOWN_ACCOUNT', [], [transferTo(MISSING_ID)], 'actions.0.accountId'],
  ])(
    'answers 422 %s to an id that does not exist, and writes nothing',
    async (code, conditions, actions, path) => {
      const rule = await simple('x');
      const body = {
        conditionsOp: 'ALL',
        conditions: conditions.length ? conditions : rule.conditions,
        actions: actions.length ? actions : rule.actions,
      };
      for (const res of [await post(body), await patch(rule.id, body)]) {
        expect(res.status).toBe(422);
        expect(res.body).toMatchObject({
          error: code,
          message: expect.stringContaining(`${path}: `) as string,
        });
      }
      expect(await listRules(ledger)).toEqual([rule]);
    },
  );

  describe('change and delete', () => {
    it('replaces a list that is sent and leaves the others as they are', async () => {
      const rule = await simple('a');
      const conditions = [onText('IMPORTED_PAYEE', 'b')];
      const changed = await patch(rule.id, { conditions }).expect(200);
      expect(changed.body).toMatchObject({
        ...rule,
        conditions,
        updatedAt: expect.any(String) as string,
      });

      const actions = [setNotes('b')];
      const again = await patch(rule.id, {
        conditionsOp: 'ANY',
        actions,
      }).expect(200);
      expect(again.body).toMatchObject({
        id: rule.id,
        position: rule.position,
        conditionsOp: 'ANY',
        conditions,
        actions,
      });
      expect(await listRules(ledger)).toEqual([again.body]);
    });

    it('changes updatedAt, except with an empty body', async () => {
      const rule = await simple('a');
      const same = await patch(rule.id, {}).expect(200);
      expect(same.body).toEqual(rule);
      const res = await patch(rule.id, { actions: rule.actions }).expect(200);
      expect(Date.parse((res.body as RuleBody).updatedAt)).toBeGreaterThan(
        Date.parse(rule.updatedAt),
      );
    });

    it('keeps the order of the conditions, sent, read and sent again', async () => {
      const conditions = ['charlie', 'alpha', 'bravo'].map((text) =>
        onText('DESCRIPTION', text),
      );
      const { id } = await createRule(ledger, conditions, [setNotes('x')]);
      const read = async () =>
        (await listRules(ledger)).find((rule) => rule.id === id)?.conditions;
      expect(await read()).toEqual(conditions);

      const reversed = conditions.toReversed();
      await patch(id, { conditions: reversed }).expect(200);
      expect(await read()).toEqual(reversed);

      await patch(id, { actions: [setNotes('y')] }).expect(200);
      expect(await read()).toEqual(reversed);
    });

    it('deletes a rule with what it has; the others keep their place', async () => {
      const payeeId = await writePayee(ledger, 'Esselunga');
      const [first, second, third] = [
        await simple('a'),
        await createRule(ledger, [onPayee(payeeId)], [setPayee(payeeId)]),
        await simple('c'),
      ];
      await request(ledger.server).delete(`${RULES}/${second.id}`).expect(204);
      expect(await listRules(ledger)).toEqual([first, third]);
      expect(await ledger.db.ruleCondition.count()).toBe(2);
      expect(await ledger.db.ruleConditionReference.count()).toBe(0);
      expect(await ledger.db.ruleAction.count()).toBe(2);
    });

    it('answers 404 RULE_NOT_FOUND to a rule that does not exist', async () => {
      for (const res of [
        await patch(MISSING_ID, {}),
        await patch(MISSING_ID, { conditionsOp: 'ANY' }),
        await request(ledger.server).delete(`${RULES}/${MISSING_ID}`),
        await move(MISSING_ID, null),
      ]) {
        expect(res.status).toBe(404);
        expect(res.body).toMatchObject({ error: 'RULE_NOT_FOUND' });
      }
    });
  });

  describe('order', () => {
    let ids: string[];

    beforeEach(async () => {
      ids = [];
      for (const text of ['a', 'b', 'c', 'd']) {
        ids.push((await simple(text)).id);
      }
    });

    // The letters are the rules as they were created: a, b, c, d.
    it.each([
      ['up', 'd', 'b', 'adbc'],
      ['to the top', 'c', 'a', 'cabd'],
      ['down', 'a', 'd', 'bcad'],
      ['to the end', 'b', null, 'acdb'],
      ['before the next, which changes nothing', 'b', 'c', 'abcd'],
      ['before itself, which changes nothing', 'b', 'b', 'abcd'],
      ['to the end when it is already there', 'd', null, 'abcd'],
    ])('moves a rule %s', async (_name, rule, before, expected) => {
      const idOf = (letter: string) => ids['abcd'.indexOf(letter)];
      const res = await move(idOf(rule), before && idOf(before)).expect(200);
      const rules = res.body as RuleBody[];
      expect(rules.map(({ id }) => id)).toEqual(expected.split('').map(idOf));
      expect(rules.map(({ position }) => position)).toEqual([1, 2, 3, 4]);
      expect(await listRules(ledger)).toEqual(rules);
    });

    it('moves across the gap that a deleted rule leaves', async () => {
      const [a, b, c, d] = ids;
      await request(ledger.server).delete(`${RULES}/${b}`).expect(204);
      const up = await move(d, a).expect(200);
      expect((up.body as RuleBody[]).map(({ id }) => id)).toEqual([d, a, c]);
      const down = await move(d, c).expect(200);
      expect((down.body as RuleBody[]).map(({ id }) => id)).toEqual([a, d, c]);
    });

    it('answers 422 UNKNOWN_RULE to a neighbour that does not exist', async () => {
      const res = await move(ids[0], MISSING_ID).expect(422);
      expect(res.body).toMatchObject({ error: 'UNKNOWN_RULE' });
      expect((await listRules(ledger)).map(({ id }) => id)).toEqual(ids);
    });
  });

  // D-91: a condition on a deleted payee stays, and only the user resolves it.
  describe('a rule on a deleted payee', () => {
    let rule: RuleBody;

    beforeEach(async () => {
      const payeeId = await writePayee(ledger, 'Bar Centrale');
      const { id } = await createRule(
        ledger,
        [onPayee(payeeId), onText('DESCRIPTION', 'BAR')],
        [setPayee(payeeId)],
      );
      await deletePayee(payeeId);
      [rule] = await listRules(ledger);
      expect(rule).toMatchObject({
        id,
        conditions: [onPayee([]), onText('DESCRIPTION', 'BAR')],
        actions: [],
      });
    });

    it('keeps the condition when only the actions or the operator change', async () => {
      for (const body of [
        { actions: [setNotes('Breakfast')] },
        { conditionsOp: 'ANY' },
      ]) {
        const res = await patch(rule.id, body).expect(200);
        expect(res.body).toMatchObject({
          ...body,
          conditions: rule.conditions,
        });
      }
    });

    it('stays without actions when only its conditions change', async () => {
      const conditions = [onText('DESCRIPTION', 'BAR')];
      const res = await patch(rule.id, { conditions }).expect(200);
      expect(res.body).toMatchObject({ conditions, actions: [] });
    });

    it('is refused when it is sent back as it was read, on the field to choose', async () => {
      const { conditionsOp, conditions, actions } = rule;
      const res = await patch(rule.id, {
        conditionsOp,
        conditions,
        actions,
      }).expect(400);
      const { message } = res.body as { message: string };
      expect(message).toContain(
        'conditions.0.payeeIds: choose a payee, or remove the condition',
      );
      expect(message).toContain('actions: ');
      expect(await listRules(ledger)).toEqual([rule]);
    });

    it('takes another payee instead', async () => {
      const other = await writePayee(ledger, 'Caffè Roma');
      const conditions = [onPayee(other), rule.conditions[1]];
      const res = await patch(rule.id, { conditions }).expect(200);
      expect(res.body).toMatchObject({ conditions });
    });
  });

  it('answers 422 UNKNOWN_PAYEE when a payee was deleted after the rule was read', async () => {
    const [kept, gone] = [
      await writePayee(ledger, 'Caffè Roma'),
      await writePayee(ledger, 'Bar Centrale'),
    ];
    const { id } = await createRule(
      ledger,
      [onPayee([kept, gone], 'ONE_OF')],
      [setNotes('Breakfast')],
    );
    const [{ conditions }] = await listRules(ledger);
    await deletePayee(gone);
    const res = await patch(id, { conditions }).expect(422);
    expect(res.body).toMatchObject({ error: 'UNKNOWN_PAYEE' });
    expect((await listRules(ledger))[0].conditions).toEqual([
      onPayee([kept], 'ONE_OF'),
    ]);
  });

  it('RUL-13: a rule on an account survives its closing, its reopening and its deletion', async () => {
    const deposit = await openAccount(ledger, { name: 'Deposit' });
    const { categoryId } = await createCategory(ledger, 'Savings', 'Interest');
    await createRule(
      ledger,
      [onText('DESCRIPTION', 'GIROCONTO')],
      [transferTo(deposit)],
    );
    await createRule(
      ledger,
      [{ field: 'ACCOUNT', operator: 'IS', accountIds: [deposit] }],
      [setCategory(categoryId)],
    );
    const before = await listRules(ledger);
    for (const path of ['close', 'reopen']) {
      await request(ledger.server)
        .post(`${ACCOUNTS}/${deposit}/${path}`)
        .send({})
        .expect(200);
      expect(await listRules(ledger)).toEqual(before);
    }
    await request(ledger.server)
      .post(`${ACCOUNTS}/${deposit}/forced-deletion`)
      .expect(200);
    const [first, second] = await listRules(ledger);
    expect(first).toMatchObject({
      conditions: before[0].conditions,
      actions: [],
    });
    expect(second).toMatchObject({
      conditions: [{ field: 'ACCOUNT', operator: 'IS', accountIds: [] }],
      actions: [setCategory(categoryId)],
    });
  });
});
