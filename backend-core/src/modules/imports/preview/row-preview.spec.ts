import type { Payee } from '@prisma/client';
import { testId } from '../../../../test/support/ids.js';
import type { RuleDefinition } from '../../rules/engine/rule-definition.js';
import { compileRules } from '../../rules/engine/rule-engine.js';
import type { ImportCandidate, ImportRow } from '../file/import-row.js';
import type { PreviewTemplate } from './preview-template.js';
import { previewRow, type RowContext, rowContext } from './row-preview.js';

const CHECKING = testId('checking');
const GROCERIES = testId('groceries');
const SUPERMARKET = testId('supermarket');
const ESSELUNGA = testId('esselunga');

const payee = (
  name: string,
  defaultCategoryId: string | null = null,
): Pick<Payee, 'id' | 'name' | 'nameKey' | 'defaultCategoryId'> => ({
  id: testId(name.toLowerCase()),
  name,
  nameKey: name.toLowerCase(),
  defaultCategoryId,
});

const template = (change: Partial<PreviewTemplate> = {}): PreviewTemplate => ({
  columns: {
    hasHeader: true,
    fields: { date: 'Date', description: 'Text', amount: 'Amount' },
  },
  startRow: null,
  delimiter: ';',
  dateFormat: 'DD/MM/YYYY',
  decimalSeparator: ',',
  signConvention: 'SIGNED',
  bookedValue: null,
  payeePrefixes: ['PAGAMENTO POS'],
  genericTexts: [],
  categoryMappings: [],
  ...change,
});
const WITH_PAYEE = {
  hasHeader: true,
  fields: { date: 'Date', description: 'Text', amount: 'Amount', payee: 'To' },
} as const;

const row = (change: Partial<ImportCandidate> = {}): ImportRow => ({
  type: 'CANDIDATE',
  line: 2,
  cells: ['03/10/2026', 'x', '-62,40'],
  candidate: {
    date: '2026-10-03',
    time: null,
    amount: -6240,
    description: 'PAGAMENTO POS ESSELUNGA MILANO 1234',
    payee: null,
    notes: null,
    bankCategory: null,
    bankId: null,
    bookingStatus: null,
    ...change,
  },
});

let sequence = 0;
const rule = (
  conditions: RuleDefinition['conditions'],
  actions: RuleDefinition['actions'],
): RuleDefinition => ({
  id: testId(`rule ${++sequence}`),
  conditionsOp: 'ALL',
  conditions,
  actions,
});
const contains = (value: string): RuleDefinition['conditions'][number] => ({
  field: 'IMPORTED_PAYEE',
  operator: 'CONTAINS',
  values: [value],
});

interface Setup {
  template?: Partial<PreviewTemplate>;
  payees?: ReturnType<typeof payee>[];
  rules?: RuleDefinition[];
  isOnBudget?: boolean;
}
const contextOf = (setup: Setup): RowContext =>
  rowContext(
    {
      id: CHECKING,
      isOnBudget: setup.isOnBudget ?? true,
      startingDate: '2026-10-01',
    },
    template(setup.template),
    setup.payees ?? [],
    compileRules(setup.rules ?? []),
  );
const preview = (change: Partial<ImportCandidate>, setup: Setup = {}) =>
  previewRow(row(change), contextOf(setup), () => Promise.resolve());

describe('the payee of a row (D-22)', () => {
  const byRule = rule(
    [contains('ESSELUNGA')],
    [{ type: 'SET_PAYEE', payeeId: ESSELUNGA }],
  );

  it('is the one of a rule, then the one with that name, then a new one', async () => {
    const esselunga = payee('Esselunga');
    const milano = payee('Esselunga Milano');
    expect(
      await preview({}, { payees: [esselunga, milano], rules: [byRule] }),
    ).toMatchObject({
      importedPayee: 'ESSELUNGA MILANO',
      payee: {
        id: ESSELUNGA,
        name: 'Esselunga',
        source: 'RULE',
        ruleId: byRule.id,
      },
    });
    // RUL-7: the case does not count.
    expect((await preview({}, { payees: [esselunga, milano] })).payee).toEqual({
      id: milano.id,
      name: 'Esselunga Milano',
      source: 'NAME',
      ruleId: null,
    });
    expect((await preview({}, { payees: [esselunga] })).payee).toEqual({
      id: null,
      name: 'ESSELUNGA MILANO',
      source: 'NEW',
      ruleId: null,
    });
  });

  it.each([
    ['IS', true],
    ['IS_NOT', false],
  ] as const)(
    'found by name is seen by a rule whose condition is "payee %s"',
    async (operator, isMet) => {
      const milano = payee('Esselunga Milano');
      const seen = rule(
        [{ field: 'PAYEE', operator, payeeIds: [milano.id] }],
        [{ type: 'SET_NOTES', notes: 'seen' }],
      );
      const { notes } = await preview({}, { payees: [milano], rules: [seen] });
      expect(notes?.value ?? null).toBe(isMet ? 'seen' : null);
    },
  );

  it('that would be new is no payee for the rules, which follow Actual in the rest', async () => {
    const without = rule(
      [{ field: 'PAYEE', operator: 'IS_NOT', payeeIds: [ESSELUNGA] }],
      [{ type: 'SET_NOTES', notes: 'none yet' }],
    );
    expect(await preview({}, { rules: [without] })).toMatchObject({
      payee: { source: 'NEW' },
      notes: { value: 'none yet', source: 'RULE' },
    });
  });

  it('RUL-3: comes from the payee column when the template has one', async () => {
    const columns = { template: { columns: WITH_PAYEE } };
    expect(await preview({ payee: 'Bar 2000' }, columns)).toMatchObject({
      importedPayee: 'Bar 2000',
      payee: { name: 'Bar 2000', source: 'NEW' },
    });
    // An empty cell is no payee: the description is not read in its place.
    expect(await preview({ payee: null }, columns)).toMatchObject({
      importedPayee: null,
      payee: { id: null, name: null, source: 'NONE', ruleId: null },
    });
  });

  it('is never proposed from a generic wording, which a payee can have as its name', async () => {
    const generic = {
      template: { genericTexts: ['STIPENDIO O PENSIONE'] },
    };
    const text = { description: 'Stipendio O Pensione' };
    expect(await preview(text, generic)).toMatchObject({
      importedPayee: 'Stipendio O Pensione',
      payee: { name: null, source: 'NONE' },
    });
    expect(
      await preview(text, {
        ...generic,
        payees: [payee('Stipendio o pensione')],
      }),
    ).toMatchObject({ payee: { source: 'NAME' } });
  });

  it('is proposed up to 100 characters, the most of a name, and never cut', async () => {
    const name = 'x'.repeat(100);
    expect((await preview({ description: name })).payee).toMatchObject({
      name,
      source: 'NEW',
    });
    expect(await preview({ description: `${name}x` })).toMatchObject({
      importedPayee: `${name}x`,
      payee: { name: null, source: 'NONE' },
    });
  });
});

describe('the category of a row (D-13, IMP-2)', () => {
  const mapped = {
    template: {
      categoryMappings: [
        { bankCategory: 'Spesa supermercato', categoryId: SUPERMARKET },
      ],
    },
  };
  const ofBank = { bankCategory: 'SPESA SUPERMERCATO' };
  const withDefault = payee('Esselunga', GROCERIES);
  const rename = rule(
    [contains('ESSELUNGA')],
    [{ type: 'SET_PAYEE', payeeId: ESSELUNGA }],
  );
  const categorise = rule(
    [contains('ESSELUNGA')],
    [{ type: 'SET_CATEGORY', categoryId: testId('big shopping') }],
  );

  it('is that of a rule, then of the payee, then of the bank, then none', async () => {
    expect(
      (
        await preview(ofBank, {
          ...mapped,
          payees: [withDefault],
          rules: [rename, categorise],
        })
      ).category,
    ).toEqual({
      id: testId('big shopping'),
      source: 'RULE',
      ruleId: categorise.id,
    });
    // The payee that a rule gave, not the one with the name.
    expect(
      (
        await preview(ofBank, {
          ...mapped,
          payees: [withDefault, payee('Esselunga Milano', SUPERMARKET)],
          rules: [rename],
        })
      ).category,
    ).toEqual({ id: GROCERIES, source: 'PAYEE_DEFAULT', ruleId: null });
    expect((await preview(ofBank, mapped)).category).toEqual({
      id: SUPERMARKET,
      source: 'BANK_MAPPING',
      ruleId: null,
    });
    for (const bankCategory of ['Ristoranti', null]) {
      expect((await preview({ bankCategory }, mapped)).category).toEqual({
        id: null,
        source: 'NONE',
        ruleId: null,
      });
    }
  });

  it('is none off budget, from any source (D-96)', async () => {
    const { category, payee: found } = await preview(ofBank, {
      ...mapped,
      payees: [withDefault],
      rules: [rename, categorise],
      isOnBudget: false,
    });
    expect(category).toEqual({ id: null, source: 'NONE', ruleId: null });
    expect(found?.id).toBe(ESSELUNGA);
  });
});

describe('the notes of a row', () => {
  it('are those of a rule, then those of the file, which stay among the original values', async () => {
    const noted = rule(
      [contains('ESSELUNGA')],
      [{ type: 'SET_NOTES', notes: 'Restaurant' }],
    );
    const notes = 'Dinner with Marco';
    expect(await preview({ notes }, { rules: [noted] })).toMatchObject({
      notes: { value: 'Restaurant', source: 'RULE', ruleId: noted.id },
      original: { notes },
    });
    expect((await preview({ notes })).notes).toEqual({
      value: notes,
      source: 'FILE',
      ruleId: null,
    });
    expect((await preview({})).notes).toEqual({
      value: null,
      source: 'NONE',
      ruleId: null,
    });
  });
});

describe('the status of a row', () => {
  it.each([
    ['2026-09-30', 'BEFORE_STARTING_BALANCE', false],
    ['2026-10-01', 'NEW', true],
    ['2026-10-02', 'NEW', true],
  ])(
    'IMP-14: on %s, with a starting balance of 2026-10-01, is %s (D-65)',
    async (date, status, isSelected) => {
      expect(await preview({ date })).toMatchObject({ status, isSelected });
    },
  );

  it.each([
    ['Booked', null, true],
    ['BOOKED', null, true],
    ['Pending', { bankStatus: 'Pending' }, false],
    [null, { bankStatus: null }, false],
  ])(
    'IMP-18: with the booking status %s, compared with "Booked" (D-85)',
    async (bookingStatus, notBooked, isSelected) => {
      expect(
        await preview(
          { bookingStatus },
          { template: { bookedValue: 'Booked' } },
        ),
      ).toMatchObject({ status: 'NEW', notBooked, isSelected });
    },
  );

  it('can be both not booked and before the starting balance', async () => {
    expect(
      await preview(
        { date: '2026-09-30', bookingStatus: 'Pending' },
        { template: { bookedValue: 'Booked' } },
      ),
    ).toMatchObject({
      status: 'BEFORE_STARTING_BALANCE',
      notBooked: { bankStatus: 'Pending' },
      isSelected: false,
    });
  });

  it('takes a row of amount 0', async () => {
    expect(await preview({ amount: 0 })).toMatchObject({
      status: 'NEW',
      original: { amount: 0 },
    });
  });
});

describe('a row with an error', () => {
  it('has its problems and the values that were read, and nothing made from them', async () => {
    const error: ImportRow = {
      type: 'ERROR',
      line: 3,
      cells: ['31/02/2026', 'BAR CENTRALE', '-1,20'],
      problems: [{ code: 'DATE_INVALID', field: 'date' }],
      readable: { amount: -120, description: 'BAR CENTRALE' },
    };
    expect(
      await previewRow(
        error,
        contextOf({ payees: [payee('Bar Centrale')] }),
        () => Promise.resolve(),
      ),
    ).toEqual({
      line: 3,
      status: 'ERROR',
      isSelected: false,
      cells: ['31/02/2026', 'BAR CENTRALE', '-1,20'],
      original: { amount: -120, description: 'BAR CENTRALE' },
      problems: [{ code: 'DATE_INVALID', field: 'date' }],
      importedPayee: null,
      payee: null,
      category: null,
      notes: null,
      notBooked: null,
    });
  });
});

describe('the rules of a row', () => {
  it('stop for the pause before each expression', async () => {
    const pause = vi.fn(() => Promise.resolve());
    const matches = rule(
      [{ field: 'DESCRIPTION', operator: 'MATCHES', values: ['POS'] }],
      [{ type: 'SET_NOTES', notes: 'x' }],
    );
    await previewRow(row(), contextOf({ rules: [matches, matches] }), pause);
    expect(pause).toHaveBeenCalledTimes(2);
  });
});
