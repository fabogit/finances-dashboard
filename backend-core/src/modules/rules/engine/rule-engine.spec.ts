import { testId } from '../../../../test/support/ids.js';
import type {
  ActionDefinition,
  ConditionDefinition,
  RuleDefinition,
} from './rule-definition.js';
import { RE2JS } from 're2js';
import {
  compileRules,
  evaluateRules,
  evaluateRulesPausing,
  RuleCandidate,
} from './rule-engine.js';

const ESSELUNGA = testId('Esselunga');
const NETFLIX = testId('Netflix');
const COOP = testId('Coop');
const CHECKING = testId('Checking');
const DEPOSIT = testId('Deposit');
const GROCERIES = testId('Food › Groceries');
const BIG_SHOPPING = testId('Food › Big shopping');

/** An imported payment at Esselunga, with what a test changes. */
const candidate = (change: Partial<RuleCandidate> = {}): RuleCandidate => ({
  accountId: CHECKING,
  isOnBudget: true,
  date: '2026-10-03',
  amount: -6000,
  description: 'PAGAMENTO POS ESSELUNGA MILANO 1234 CARTA *5678 03/10',
  importedPayee: 'ESSELUNGA MILANO',
  bankCategory: 'Spesa',
  payeeId: null,
  categoryId: null,
  notes: null,
  ...change,
});

/** Rules in order, whose ids are "rule 1", "rule 2"… */
const rules = (
  ...definitions: {
    op?: 'ALL' | 'ANY';
    when: ConditionDefinition[];
    sets: ActionDefinition[];
  }[]
): RuleDefinition[] =>
  definitions.map(({ op = 'ALL', when, sets }, i) => ({
    id: `rule ${i + 1}`,
    conditionsOp: op,
    conditions: when,
    actions: sets,
  }));

const importedPayeeContains = (text: string): ConditionDefinition => ({
  field: 'IMPORTED_PAYEE',
  operator: 'CONTAINS',
  values: [text],
});
const payeeIs = (id: string): ConditionDefinition => ({
  field: 'PAYEE',
  operator: 'IS',
  payeeIds: [id],
});
const setPayee = (payeeId: string): ActionDefinition => ({
  type: 'SET_PAYEE',
  payeeId,
});
const setCategory = (categoryId: string): ActionDefinition => ({
  type: 'SET_CATEGORY',
  categoryId,
});
const setNotes = (notes: string): ActionDefinition => ({
  type: 'SET_NOTES',
  notes,
});

const run = (definitions: RuleDefinition[], on: RuleCandidate) =>
  evaluateRules(compileRules(definitions), on);

/** Whether a rule with this one condition matches. */
const holds = (condition: ConditionDefinition, on: RuleCandidate): boolean =>
  run(rules({ when: [condition], sets: [setNotes('matched')] }), on).notes !==
  null;

const NOTHING = {
  payeeId: null,
  categoryId: null,
  notes: null,
  transferAccountId: null,
};

describe('evaluateRules', () => {
  it('RUL-2: gives each row the payee of the rule its text matches', () => {
    const renames = rules(
      {
        when: [importedPayeeContains('ESSELUNGA')],
        sets: [setPayee(ESSELUNGA)],
      },
      { when: [importedPayeeContains('NETFLIX')], sets: [setPayee(NETFLIX)] },
    );
    const payees = [
      'ESSELUNGA MILANO',
      'ESSELUNGA VIA FARINI',
      'NETFLIX.COM',
      'COOP',
    ].map(
      (importedPayee) =>
        run(renames, candidate({ importedPayee })).payeeId?.value,
    );
    expect(payees).toEqual([ESSELUNGA, ESSELUNGA, NETFLIX, undefined]);
  });

  it('RUL-5: the first rule that sets a field wins, and a later rule sees it', () => {
    const ordered = rules(
      {
        when: [importedPayeeContains('ESSELUNGA')],
        sets: [setPayee(ESSELUNGA)],
      },
      {
        when: [
          payeeIs(ESSELUNGA),
          { field: 'AMOUNT', operator: 'LESS_THAN', amount: -15000 },
        ],
        sets: [setCategory(BIG_SHOPPING)],
      },
      { when: [payeeIs(ESSELUNGA)], sets: [setCategory(GROCERIES)] },
    );
    expect(run(ordered, candidate({ amount: -18000 }))).toEqual({
      ...NOTHING,
      payeeId: { value: ESSELUNGA, ruleId: 'rule 1' },
      categoryId: { value: BIG_SHOPPING, ruleId: 'rule 2' },
    });
    expect(run(ordered, candidate({ amount: -6000 })).categoryId).toEqual({
      value: GROCERIES,
      ruleId: 'rule 3',
    });
  });

  it('replaces the payee the transaction has, for itself and for later rules', () => {
    const outcome = run(
      rules(
        { when: [payeeIs(COOP)], sets: [setPayee(ESSELUNGA)] },
        { when: [payeeIs(COOP)], sets: [setNotes('still Coop')] },
        { when: [payeeIs(ESSELUNGA)], sets: [setCategory(GROCERIES)] },
      ),
      candidate({ payeeId: COOP }),
    );
    expect(outcome).toEqual({
      ...NOTHING,
      payeeId: { value: ESSELUNGA, ruleId: 'rule 1' },
      categoryId: { value: GROCERIES, ruleId: 'rule 3' },
    });
  });

  it('RUL-10: never touches the fields to keep, and tests the payee kept', () => {
    const outcome = evaluateRules(
      compileRules(
        rules(
          {
            when: [payeeIs(ESSELUNGA)],
            sets: [setPayee(COOP), setCategory(GROCERIES)],
          },
          {
            when: [payeeIs(ESSELUNGA)],
            sets: [setNotes('Weekly shopping')],
          },
        ),
      ),
      candidate({ payeeId: ESSELUNGA, categoryId: BIG_SHOPPING }),
      new Set(['payeeId', 'categoryId']),
    );
    expect(outcome).toEqual({
      ...NOTHING,
      notes: { value: 'Weekly shopping', ruleId: 'rule 2' },
    });
  });

  it('gives no category on an off-budget account (D-96)', () => {
    const outcome = run(
      rules({
        when: [importedPayeeContains('ESSELUNGA')],
        sets: [setCategory(GROCERIES), setNotes('Shopping')],
      }),
      candidate({ isOnBudget: false }),
    );
    expect(outcome.categoryId).toBeNull();
    expect(outcome.notes?.value).toBe('Shopping');
  });

  it('reports the first transfer, without applying it', () => {
    const outcome = run(
      rules(
        {
          when: [importedPayeeContains('ESSELUNGA')],
          sets: [
            { type: 'TRANSFER_TO', accountId: DEPOSIT },
            setPayee(ESSELUNGA),
          ],
        },
        {
          when: [importedPayeeContains('ESSELUNGA')],
          sets: [{ type: 'TRANSFER_TO', accountId: CHECKING }],
        },
      ),
      candidate(),
    );
    expect(outcome.transferAccountId).toEqual({
      value: DEPOSIT,
      ruleId: 'rule 1',
    });
    expect(outcome.payeeId?.value).toBe(ESSELUNGA);
  });

  it('needs every condition with ALL, and one with ANY', () => {
    const when = [
      importedPayeeContains('ESSELUNGA'),
      importedPayeeContains('COOP'),
    ];
    const sets = [setNotes('matched')];
    expect(run(rules({ op: 'ALL', when, sets }), candidate()).notes).toBeNull();
    expect(
      run(rules({ op: 'ANY', when, sets }), candidate()).notes,
    ).not.toBeNull();
  });

  it('never matches a rule with no conditions, and a rule with no actions sets nothing', () => {
    for (const op of ['ALL', 'ANY'] as const) {
      expect(
        run(
          rules({ op, when: [], sets: [setNotes('all of them')] }),
          candidate(),
        ),
      ).toEqual(NOTHING);
    }
    expect(
      run(
        rules({ when: [importedPayeeContains('ESSELUNGA')], sets: [] }),
        candidate(),
      ),
    ).toEqual(NOTHING);
  });
});

// RUL-9 and D-93: every operator of every field.
describe('the conditions', () => {
  const on = (importedPayee: string | null) => candidate({ importedPayee });
  const text = (
    operator: Extract<
      ConditionDefinition,
      { field: 'DESCRIPTION' | 'IMPORTED_PAYEE' | 'BANK_CATEGORY' }
    >['operator'],
    ...values: string[]
  ): ConditionDefinition => ({ field: 'IMPORTED_PAYEE', operator, values });

  it.each([
    ['IS', ['esselunga milano'], true],
    ['IS', ['ESSELUNGA'], false],
    ['IS_NOT', ['esselunga milano'], false],
    ['IS_NOT', ['ESSELUNGA'], true],
    ['ONE_OF', ['coop', 'esselunga milano'], true],
    ['ONE_OF', ['coop', 'conad'], false],
    ['NOT_ONE_OF', ['coop', 'esselunga milano'], false],
    ['NOT_ONE_OF', ['coop', 'conad'], true],
    ['CONTAINS', ['lunga mil'], true],
    ['CONTAINS', ['coop'], false],
    ['DOES_NOT_CONTAIN', ['lunga mil'], false],
    ['DOES_NOT_CONTAIN', ['coop'], true],
    ['STARTS_WITH', ['esselunga '], true],
    ['STARTS_WITH', ['milano'], false],
    ['MATCHES', ['^esse.*(milano|roma)$'], true],
    ['MATCHES', ['^milano'], false],
  ] as const)('text %s %j: %s', (operator, values, expected) => {
    expect(holds(text(operator, ...values), on('ESSELUNGA MILANO'))).toBe(
      expected,
    );
  });

  it('reads each text of the bank from its own field', () => {
    const contains = (
      field: 'DESCRIPTION' | 'IMPORTED_PAYEE' | 'BANK_CATEGORY',
      value: string,
    ) => holds({ field, operator: 'CONTAINS', values: [value] }, candidate());
    expect(contains('DESCRIPTION', 'carta')).toBe(true);
    expect(contains('BANK_CATEGORY', 'spesa')).toBe(true);
    expect(contains('IMPORTED_PAYEE', 'spesa')).toBe(false);
  });

  it('does not take the wildcards of a pattern for one in a plain text', () => {
    expect(holds(text('CONTAINS', '.*'), on('ESSELUNGA'))).toBe(false);
    expect(holds(text('CONTAINS', '%'), on('SCONTO 10% COOP'))).toBe(true);
  });

  it.each(['DESCRIPTION', 'IMPORTED_PAYEE', 'BANK_CATEGORY'] as const)(
    'no operator holds on a missing %s, not even a negative one',
    (field) => {
      const missing = candidate({
        description: null,
        importedPayee: null,
        bankCategory: null,
      });
      const operators = [
        'IS',
        'IS_NOT',
        'ONE_OF',
        'NOT_ONE_OF',
        'CONTAINS',
        'DOES_NOT_CONTAIN',
        'STARTS_WITH',
        'MATCHES',
      ] as const;
      for (const operator of operators) {
        expect(holds({ field, operator, values: ['X'] }, missing)).toBe(false);
      }
    },
  );

  it('never matches an expression that is no longer accepted', () => {
    expect(holds(text('MATCHES', 'ESSELUNGA('), on('ESSELUNGA('))).toBe(false);
  });

  describe('on a payee', () => {
    const payee = (
      operator: 'IS' | 'IS_NOT' | 'ONE_OF' | 'NOT_ONE_OF',
      ...payeeIds: string[]
    ): ConditionDefinition => ({ field: 'PAYEE', operator, payeeIds });

    it.each([
      ['IS', [ESSELUNGA], true],
      ['IS', [COOP], false],
      ['IS_NOT', [ESSELUNGA], false],
      ['IS_NOT', [COOP], true],
      ['ONE_OF', [COOP, ESSELUNGA], true],
      ['ONE_OF', [COOP], false],
      ['NOT_ONE_OF', [COOP, ESSELUNGA], false],
      ['NOT_ONE_OF', [COOP], true],
    ] as const)('%s %j: %s', (operator, ids, expected) => {
      expect(
        holds(payee(operator, ...ids), candidate({ payeeId: ESSELUNGA })),
      ).toBe(expected);
    });

    it('the negative ones hold on a transaction with no payee', () => {
      const none = candidate({ payeeId: null });
      expect(holds(payee('IS', ESSELUNGA), none)).toBe(false);
      expect(holds(payee('ONE_OF', ESSELUNGA), none)).toBe(false);
      expect(holds(payee('IS_NOT', ESSELUNGA), none)).toBe(true);
      expect(holds(payee('NOT_ONE_OF', ESSELUNGA), none)).toBe(true);
    });

    it('RUL-12: on a deleted payee only the negative ones hold, always', () => {
      for (const payeeId of [null, ESSELUNGA]) {
        const row = candidate({ payeeId });
        expect(holds(payee('IS'), row)).toBe(false);
        expect(holds(payee('ONE_OF'), row)).toBe(false);
        expect(holds(payee('IS_NOT'), row)).toBe(true);
        expect(holds(payee('NOT_ONE_OF'), row)).toBe(true);
      }
    });
  });

  it('on an account, and RUL-13 on a deleted one', () => {
    const account = (
      operator: 'IS' | 'IS_NOT' | 'ONE_OF' | 'NOT_ONE_OF',
      ...accountIds: string[]
    ) => holds({ field: 'ACCOUNT', operator, accountIds }, candidate());
    expect(account('IS', CHECKING)).toBe(true);
    expect(account('IS', DEPOSIT)).toBe(false);
    expect(account('IS_NOT', DEPOSIT)).toBe(true);
    expect(account('ONE_OF', DEPOSIT, CHECKING)).toBe(true);
    expect(account('NOT_ONE_OF', DEPOSIT, CHECKING)).toBe(false);
    expect(account('IS')).toBe(false);
    expect(account('IS_NOT')).toBe(true);
  });

  describe('on an amount', () => {
    const amount = (
      condition: Extract<ConditionDefinition, { amount: number }>,
      of: number,
    ) => holds(condition, candidate({ amount: of }));

    it.each([
      [{ operator: 'IS', amount: -6000 }, [-6000], [6000, -5999]],
      [{ operator: 'GREATER_THAN', amount: -6000 }, [-5999, 1], [-6000]],
      [{ operator: 'LESS_THAN', amount: -6000 }, [-6001], [-6000, 0]],
      [
        { operator: 'IS_BETWEEN', amount: -20000, amountTo: -15000 },
        [-20000, -17000, -15000],
        [-20001, -14999, 17000],
      ],
    ] as const)('signed, %j', (condition, yes, no) => {
      for (const of of yes) {
        expect(amount({ field: 'AMOUNT', ...condition }, of)).toBe(true);
      }
      for (const of of no) {
        expect(amount({ field: 'AMOUNT', ...condition }, of)).toBe(false);
      }
    });

    it('money in and money out compare a positive number, on their side only', () => {
      const over = (field: 'AMOUNT_IN' | 'AMOUNT_OUT', of: number) =>
        amount({ field, operator: 'GREATER_THAN', amount: 5000 }, of);
      expect(over('AMOUNT_IN', 6000)).toBe(true);
      expect(over('AMOUNT_IN', -6000)).toBe(false);
      expect(over('AMOUNT_OUT', -6000)).toBe(true);
      expect(over('AMOUNT_OUT', 6000)).toBe(false);
      const under = (field: 'AMOUNT_IN' | 'AMOUNT_OUT', of: number) =>
        amount({ field, operator: 'LESS_THAN', amount: 5000 }, of);
      expect(under('AMOUNT_IN', -6000)).toBe(false);
      expect(under('AMOUNT_OUT', 6000)).toBe(false);
    });

    it('an amount of 0 is both money in and money out, as in Actual Budget', () => {
      for (const field of ['AMOUNT_IN', 'AMOUNT_OUT'] as const) {
        expect(amount({ field, operator: 'IS', amount: 0 }, 0)).toBe(true);
      }
    });
  });

  it('on a date', () => {
    const date = (operator: 'IS' | 'BEFORE' | 'AFTER', day: string) =>
      holds(
        { field: 'DATE', operator, date: day },
        candidate({ date: '2026-10-03' }),
      );
    expect(date('IS', '2026-10-03')).toBe(true);
    expect(date('IS', '2026-10-04')).toBe(false);
    expect(date('BEFORE', '2026-10-04')).toBe(true);
    expect(date('BEFORE', '2026-10-03')).toBe(false);
    expect(date('AFTER', '2026-10-02')).toBe(true);
    expect(date('AFTER', '2026-10-03')).toBe(false);
  });
});

describe('regular expressions in the engine', () => {
  const matches = (text: string): ConditionDefinition => ({
    field: 'DESCRIPTION',
    operator: 'MATCHES',
    values: [text],
  });
  const two = rules(
    {
      op: 'ANY',
      when: [matches('nothing'), matches('esselunga'), matches('never read')],
      sets: [setPayee(ESSELUNGA)],
    },
    { when: [payeeIs(ESSELUNGA), matches('milano')], sets: [setPayee(COOP)] },
  );

  it('pauses before each expression it runs, inside a rule too, and answers the same', async () => {
    const pause = vi.fn(() => Promise.resolve());
    const compiled = compileRules(two);
    const outcome = await evaluateRulesPausing(compiled, candidate(), pause);
    expect(outcome).toEqual(evaluateRules(compiled, candidate()));
    expect(outcome.payeeId).toEqual({ value: ESSELUNGA, ruleId: 'rule 1' });
    // The third of the first rule is not reached.
    expect(pause).toHaveBeenCalledTimes(3);
  });

  it('compiles no expression for a transaction without a text', () => {
    const compile = vi.spyOn(RE2JS, 'compile');
    const byHand = candidate({ description: null });
    expect(evaluateRules(compileRules(two), byHand).payeeId).toBeNull();
    expect(compile).not.toHaveBeenCalled();
    compile.mockRestore();
  });
});
