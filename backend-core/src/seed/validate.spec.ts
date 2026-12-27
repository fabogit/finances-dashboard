import { UserBuilder } from './builder.js';
import { mergeSeedData, type SeedData } from './data.js';
import {
  assertValid,
  SeedValidationError,
  validateSeedData,
} from './validate.js';
import { MISSING_ID, testId } from '../../test/support/ids.js';

const USER_A = testId('user');
const USER_B = testId('other user');
const STAMP = new Date(Date.UTC(2026, 11, 3));
const d = (y: number, m: number, day: number) =>
  new Date(Date.UTC(y, m - 1, day));

/** A small valid dataset with one of everything, for two users. */
function sample(): SeedData {
  const a = new UserBuilder({
    userId: USER_A,
    timeZone: 'Europe/Rome',
    stamp: STAMP,
  });
  a.user();
  const boot = a.bootstrapCategories();
  const groceries = boot.categories.get('GROCERIES')!;
  const checking = a.account({
    name: 'Checking',
    type: 'CHECKING',
    isOnBudget: true,
  });
  const deposit = a.account({
    name: 'Deposit',
    type: 'SAVINGS',
    isOnBudget: true,
  });
  const brokerage = a.account({
    name: 'Brokerage',
    type: 'INVESTMENT',
    isOnBudget: false,
  });
  const old = a.account({
    name: 'Old',
    type: 'SAVINGS',
    isOnBudget: true,
    closedAt: d(2026, 6, 1),
  });
  for (const id of [checking, deposit, brokerage, old])
    a.startingBalance(id, d(2026, 1, 1), 100_000);
  const esselunga = a.payee('Esselunga', groceries);
  a.transaction({
    accountId: checking,
    date: d(2026, 2, 3),
    amount: -5_000,
    categoryId: groceries,
    payeeId: esselunga,
    description: 'POS ESSELUNGA',
    bankId: 'B1',
  });
  a.adjustment(brokerage, d(2026, 3, 1), 35_000);
  a.transfer({
    from: checking,
    to: deposit,
    amount: 30_000,
    date: d(2026, 2, 28),
  });
  a.transfer({
    from: checking,
    to: brokerage,
    amount: 20_000,
    date: d(2026, 2, 28),
    fromCategoryId: boot.categories.get('INVESTMENTS')!,
  });
  a.transfer({
    from: old,
    to: checking,
    amount: 100_000,
    date: d(2026, 6, 1),
    notes: 'Closing account',
  });
  const template = a.template({
    name: 'Fineco account',
    delimiter: ';',
    columns: {
      hasHeader: true,
      fields: { date: 'Data', description: 'Descrizione', amount: 'Importo' },
    },
    dateFormat: 'DD/MM/YYYY',
    decimalSeparator: ',',
    signConvention: 'SIGNED',
  });
  a.mapping(template, 'Spesa supermercato', groceries);
  a.rule({
    conditionsOp: 'ALL',
    conditions: [
      {
        field: 'IMPORTED_PAYEE',
        operator: 'CONTAINS',
        textValues: ['ESSELUNGA'],
      },
      { field: 'PAYEE', operator: 'IS', payeeIds: [esselunga] },
      { field: 'AMOUNT', operator: 'LESS_THAN', amount: -15_000 },
      { field: 'ACCOUNT', operator: 'ONE_OF', accountIds: [checking, deposit] },
    ],
    actions: [
      { type: 'SET_PAYEE', payeeId: esselunga },
      { type: 'SET_CATEGORY', categoryId: groceries },
      { type: 'TRANSFER_TO', accountId: deposit },
      { type: 'SET_NOTES', notes: 'Weekly' },
    ],
  });
  a.budget(groceries, d(2026, 2, 1), { amount: 40_000 });
  a.budget(groceries, d(2026, 3, 1), { percentOfIncome: 1250 });
  a.goal({
    name: 'Emergency fund',
    targetAmount: 1_000_000,
    accountId: deposit,
  });
  a.goal(
    {
      name: 'Emergency fund',
      targetAmount: 500_000,
      accountId: deposit,
      status: 'ARCHIVED',
    },
    '#archived',
  );

  const b = new UserBuilder({
    userId: USER_B,
    timeZone: 'America/New_York',
    stamp: STAMP,
  });
  b.user();
  const bBoot = b.bootstrapCategories();
  const bChecking = b.account({
    name: 'Checking',
    type: 'CHECKING',
    isOnBudget: true,
  });
  b.startingBalance(bChecking, d(2026, 1, 1), 0);
  b.transaction({
    accountId: bChecking,
    date: d(2026, 2, 3),
    amount: -100,
    categoryId: bBoot.categories.get('GROCERIES')!,
  });
  return mergeSeedData(a.build(), b.build());
}

const clone = (): SeedData => structuredClone(sample());

describe('validateSeedData', () => {
  it('accepts a valid dataset of two users, even with the same names, keys and bank ids', () => {
    expect(validateSeedData(sample())).toEqual([]);
    expect(() => assertValid(sample())).not.toThrow();
  });

  it('keeps the rows of the two users apart: no shared id', () => {
    const data = sample();
    const idsA = new Set(
      data.transactions.filter((t) => t.userId === USER_A).map((t) => t.id),
    );
    expect(
      data.transactions
        .filter((t) => t.userId === USER_B)
        .every((t) => !idsA.has(t.id)),
    ).toBe(true);
  });

  const cases: [string, (data: SeedData) => void, RegExp][] = [
    [
      'a repeated id',
      (x) => {
        x.payees.push({ ...x.payees[0] });
      },
      /id is used twice/,
    ],
    [
      'a wrong nameKey (D-110)',
      (x) => {
        x.accounts[0].nameKey = 'CHECKING';
      },
      /nameKey .* is not toNameKey/,
    ],
    [
      'a name with spaces',
      (x) => {
        x.payees[0].name = ' Esselunga ';
      },
      /surrounding spaces/,
    ],
    [
      'two accounts with the same nameKey',
      (x) => {
        x.accounts[1].nameKey = x.accounts[0].nameKey;
        x.accounts[1].name = x.accounts[0].name;
      },
      /unique \(userId, nameKey\)/,
    ],
    [
      'a reference to the category of another user (D-111)',
      (x) => {
        x.transactions[1].categoryId = x.categories.find(
          (c) => c.userId === USER_B,
        )!.id;
      },
      /another user/,
    ],
    [
      'a reference to a row that is not written',
      (x) => {
        x.transactions[1].payeeId = MISSING_ID;
      },
      /not written/,
    ],
    [
      'an account without a starting balance (BAL-5)',
      (x) => {
        x.transactions = x.transactions.filter(
          (t) =>
            !(
              t.kind === 'STARTING_BALANCE' && t.accountId === x.accounts[0].id
            ),
        );
      },
      /0 starting balances/,
    ],
    [
      'an account with two starting balances',
      (x) => {
        x.transactions.push({ ...x.transactions[0], id: 'dup' });
      },
      /2 starting balances/,
    ],
    [
      'a transaction before the starting balance (BAL-6)',
      (x) => {
        x.transactions[8].date = d(2025, 12, 31);
      },
      /before the starting balance/,
    ],
    [
      'a category on an adjustment (D-69)',
      (x) => {
        const t = x.transactions.find((r) => r.kind === 'ADJUSTMENT')!;
        t.categoryId = x.categories[0].id;
      },
      /ADJUSTMENT has a category/,
    ],
    [
      'a category on an off-budget account (D-96)',
      (x) => {
        const t = x.transactions.find((r) => r.kind === 'ADJUSTMENT')!;
        t.kind = 'REGULAR';
        t.categoryId = x.categories[0].id;
      },
      /off-budget account/,
    ],
    [
      'a transfer without a counterpart',
      (x) => {
        const t = x.transactions.find((r) => r.kind === 'TRANSFER')!;
        t.transferId = null;
      },
      /without a counterpart/,
    ],
    [
      'a transfer whose counterpart does not point back',
      (x) => {
        const t = x.transactions.filter((r) => r.kind === 'TRANSFER')[1];
        t.transferId = x.transactions.filter(
          (r) => r.kind === 'TRANSFER',
        )[2].id;
      },
      /does not point back|unique/,
    ],
    [
      'a transfer with amounts that are not opposite (TRF-1)',
      (x) => {
        x.transactions.find((r) => r.kind === 'TRANSFER')!.amount -= 1;
      },
      /opposite amount/,
    ],
    [
      'a transfer with a payee (D-72)',
      (x) => {
        x.transactions.find((r) => r.kind === 'TRANSFER')!.payeeId =
          x.payees[0].id;
      },
      /no payee/,
    ],
    [
      'a category on a transfer between two on-budget accounts (D-25)',
      (x) => {
        x.transactions.find((r) => r.kind === 'TRANSFER')!.categoryId =
          x.categories[0].id;
      },
      /not the on-budget side/,
    ],
    [
      'a closed account with a balance (BAL-9)',
      (x) => {
        // the closing transfer takes 990.00 out of an account that has 1,000.00
        x.transactions.find(
          (r) => r.notes === 'Closing account' && r.amount < 0,
        )!.amount = -99_000;
        x.transactions.find(
          (r) => r.notes === 'Closing account' && r.amount > 0,
        )!.amount = 99_000;
      },
      /closed with a balance/,
    ],
    [
      'an account closed before its starting balance (BAL-6, BAL-16)',
      (x) => {
        const closed = x.accounts.find((a) => a.closedAt)!;
        closed.closedAt = d(2000, 1, 1);
      },
      /closed before its starting balance/,
    ],
    [
      'a row after the closing of its account (BAL-16)',
      (x) => {
        x.transactions.find(
          (r) => r.notes === 'Closing account' && r.amount < 0,
        )!.date = d(2026, 7, 1);
      },
      /after the closing/,
    ],
    [
      'a date built in the local time zone (DM-1)',
      (x) => {
        x.transactions[1].date = new Date(2026, 1, 3);
      },
      /not a UTC calendar date/,
    ],
    [
      'an amount over 32 bits (D-59)',
      (x) => {
        x.transactions[1].amount = 2 ** 31;
      },
      /within 32 bits/,
    ],
    [
      'an operator that does not fit the field (D-93)',
      (x) => {
        x.ruleConditions.find((c) => c.field === 'PAYEE')!.operator =
          'CONTAINS';
      },
      /not valid for PAYEE/,
    ],
    [
      'an invalid regular expression (RUL-9)',
      (x) => {
        const c = x.ruleConditions[0];
        c.operator = 'MATCHES';
        c.textValues = ['ESSELUNGA('];
      },
      /regular expression/,
    ],
    [
      'an expression that JavaScript accepts and the rules do not (RUL-9)',
      (x) => {
        const c = x.ruleConditions[0];
        c.operator = 'MATCHES';
        c.textValues = ['(?=ESSELUNGA)'];
      },
      /regular expression/,
    ],
    [
      'a condition reference that sets both payee and account',
      (x) => {
        x.ruleConditionReferences[0].accountId = x.accounts[0].id;
      },
      /exactly one of payeeId and accountId/,
    ],
    [
      'an action that sets the wrong column',
      (x) => {
        x.ruleActions.find((a) => a.type === 'SET_NOTES')!.payeeId =
          x.payees[0].id;
      },
      /exactly the column of its type/,
    ],
    [
      'a budget on a day that is not the first (D-17)',
      (x) => {
        x.monthlyBudgets[0].month = d(2026, 2, 2);
      },
      /first day of a month/,
    ],
    [
      'a budget with an amount and a percentage',
      (x) => {
        x.monthlyBudgets[0].percentOfIncome = 100;
      },
      /exactly one of amount and percentOfIncome/,
    ],
    [
      'a percentage of zero (D-101)',
      (x) => {
        x.monthlyBudgets[1].percentOfIncome = 0;
      },
      /1 to 10000/,
    ],
    [
      'a match window of 91 days (D-88)',
      (x) => {
        x.importTemplates[0].matchWindowDays = 91;
      },
      /1 to 90/,
    ],
    [
      'a goal that is not archived without its active columns (D-110)',
      (x) => {
        x.savingsGoals[0].activeNameKey = null;
      },
      /activeAccountId and activeNameKey/,
    ],
    [
      'an archived goal that keeps its active columns (D-107)',
      (x) => {
        x.savingsGoals[1].activeAccountId = x.savingsGoals[1].accountId;
      },
      /activeAccountId and activeNameKey/,
    ],
    [
      'a goal with a target of zero',
      (x) => {
        x.savingsGoals[0].targetAmount = 0;
      },
      /more than zero/,
    ],
  ];

  it.each(cases)('rejects %s', (_name, mutate, message) => {
    const data = clone();
    mutate(data);
    const problems = validateSeedData(data);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join('\n')).toMatch(message);
  });

  // A unique constraint scoped by a parent carries userId too, so that a row
  // of one user never collides with a row of another (#158, D-130): the
  // validator repeats each constraint with its userId, as the database has it.
  const parentScopedUniques: [string, (x: SeedData) => void][] = [
    [
      '(userId, accountId, bankId)',
      (x) => {
        const t = x.transactions.find((r) => r.bankId !== null)!;
        x.transactions.push({ ...t, id: 'duplicate' });
      },
    ],
    [
      '(userId, accountId, importHash)',
      (x) => {
        const [t, u] = x.transactions;
        t.importHash = u.importHash = 'same-hash';
        u.accountId = t.accountId;
      },
    ],
    [
      '(userId, groupId, nameKey)',
      (x) => {
        x.categories.push({ ...x.categories[0], id: 'duplicate' });
      },
    ],
    [
      '(userId, templateId, bankCategory)',
      (x) => {
        x.importTemplateMappings.push({
          ...x.importTemplateMappings[0],
          id: 'duplicate',
        });
      },
    ],
    [
      '(userId, conditionId, payeeId)',
      (x) => {
        const r = x.ruleConditionReferences.find((c) => c.payeeId !== null)!;
        x.ruleConditionReferences.push({ ...r, id: 'duplicate' });
      },
    ],
    [
      '(userId, conditionId, accountId)',
      (x) => {
        const r = x.ruleConditionReferences.find((c) => c.accountId !== null)!;
        x.ruleConditionReferences.push({ ...r, id: 'duplicate' });
      },
    ],
    [
      '(userId, ruleId, type)',
      (x) => {
        x.ruleActions.push({ ...x.ruleActions[0], id: 'duplicate' });
      },
    ],
    [
      '(userId, categoryId, month)',
      (x) => {
        x.monthlyBudgets.push({ ...x.monthlyBudgets[0], id: 'duplicate' });
      },
    ],
    [
      '(userId, activeAccountId)',
      (x) => {
        const g = x.savingsGoals.find((r) => r.activeAccountId !== null)!;
        x.savingsGoals.push({ ...g, id: 'duplicate', nameKey: 'other' });
      },
    ],
  ];

  it.each(parentScopedUniques)(
    'names the unique %s with userId first',
    (label, mutate) => {
      const data = clone();
      mutate(data);
      expect(validateSeedData(data).join('\n')).toContain(
        `breaks the unique ${label}`,
      );
    },
  );

  it('throws one error that lists every problem', () => {
    const data = clone();
    data.accounts[0].nameKey = 'X';
    data.monthlyBudgets[0].month = d(2026, 2, 2);
    try {
      assertValid(data);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(SeedValidationError);
      expect((error as SeedValidationError).problems).toHaveLength(2);
    }
  });
});
