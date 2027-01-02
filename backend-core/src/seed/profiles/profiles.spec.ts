import { createImportTemplateSchema } from '../../modules/import-templates/dto/create-import-template.dto.js';
import { ImportField } from '../../modules/import-templates/import-columns.js';
import type { SeedOptions } from '../args.js';
import { BOOTSTRAP_CATEGORY_GROUPS } from '../../common/bootstrap-categories.js';
import { importedPayeeFromDescription } from '../../modules/payees/imported-payee.js';
import { SEED_PROFILES, type SeedProfile } from '../constants.js';
import type { SeedData } from '../data.js';
import { toIsoDate } from '../dates.js';
import { validateSeedData } from '../validate.js';
import { buildProfile } from './index.js';
import { secondUserId } from './edge.js';
import { testId } from '../../../test/support/ids.js';

const USER = testId('user');
const TODAY = new Date(Date.UTC(2026, 11, 3));

const options = (
  profile: SeedProfile,
  extra: Partial<SeedOptions> = {},
): SeedOptions => ({
  profile,
  seed: 1,
  months: 12,
  today: TODAY,
  userId: USER,
  ...extra,
});

const build = (profile: SeedProfile, extra: Partial<SeedOptions> = {}) =>
  buildProfile(options(profile, extra));

const forUser = <T extends { userId: string }>(rows: T[], userId: string) =>
  rows.filter((r) => r.userId === userId);

describe.each(SEED_PROFILES)('profile %s', (profile) => {
  it('is valid for the defaults', () => {
    expect(validateSeedData(build(profile))).toEqual([]);
  });

  it.each([
    ['one month', { months: 1 }],
    ['sixty months', { months: 60 }],
    ['a first of the month', { today: new Date(Date.UTC(2027, 2, 1)) }],
    ['a leap day', { today: new Date(Date.UTC(2028, 1, 29)) }],
    ['the 31st of January', { today: new Date(Date.UTC(2026, 0, 31)) }],
    ['another seed', { seed: 987_654 }],
    ['the largest seed', { seed: 2 ** 32 - 1 }],
  ] as [string, Partial<SeedOptions>][])('is valid for %s', (_name, extra) => {
    expect(validateSeedData(build(profile, extra))).toEqual([]);
  });

  it('gives the same rows, ids and timestamps for the same options (D-132)', () => {
    expect(build(profile)).toEqual(build(profile));
  });

  it('gives other ids for another user', () => {
    const other = testId('other user');
    const a = build(profile);
    const b = build(profile, { userId: other });
    const ids = (data: SeedData) =>
      new Set(
        [...data.users, ...data.accounts, ...data.categories].map((r) => r.id),
      );
    const common = [...ids(a)].filter((id) => ids(b).has(id));
    expect(common).toEqual([]);
  });

  it('gives an import hash to every row with a description or a bank id, as the import does (D-86)', () => {
    const rows = build(profile).transactions.filter(
      (t) =>
        t.importHash === null && (t.description !== null || t.bankId !== null),
    );
    expect(rows.map((t) => t.description)).toEqual([]);
  });

  it('gives an imported row the payee that the cleanup reads in its description (RUL-1)', () => {
    const data = build(profile);
    // The files of a user come from one bank, whose wordings are those of
    // "Fineco account" (D-158); `minimal` has no template, so no wordings.
    const listsOf = (userId: string) => {
      const template = forUser(data.importTemplates, userId).find(
        (t) => t.name === 'Fineco account',
      );
      return {
        prefixes: template?.payeePrefixes ?? [],
        genericTexts: template?.genericTexts ?? [],
      };
    };
    const wrong = data.transactions.filter(
      (t) =>
        t.importHash !== null &&
        t.importedPayee !==
          importedPayeeFromDescription(t.description!, listsOf(t.userId)).text,
    );
    expect(wrong.map((t) => [t.description, t.importedPayee])).toEqual([]);
  });

  it('stamps every row with today at midnight UTC', () => {
    const data = build(profile);
    for (const user of data.users) {
      expect(user.createdAt).toEqual(TODAY);
      expect(user.updatedAt).toEqual(TODAY);
    }
  });
});

describe('the seed makes the data depend on the seed and on today', () => {
  it.each(['minimal', 'demo', 'edge'] as const)(
    '%s changes with --seed',
    (profile) => {
      expect(build(profile, { seed: 2 })).not.toEqual(build(profile));
    },
  );

  it('empty does not depend on --seed or --months', () => {
    expect(build('empty', { seed: 2, months: 3 })).toEqual(build('empty'));
  });

  it('demo moves with --today: nothing is ever dated after it, and the history ends there', () => {
    for (const day of [new Date(Date.UTC(2026, 5, 15)), TODAY]) {
      const dates = build('demo', { today: day }).transactions.map((t) =>
        t.date.getTime(),
      );
      expect(Math.max(...dates)).toBeLessThanOrEqual(day.getTime());
      expect(Math.max(...dates)).toBeGreaterThan(
        day.getTime() - 40 * 86_400_000,
      );
    }
  });
});

describe('empty', () => {
  it('has the user and the bootstrap categories, each with its systemKey (D-28, CAT-8)', () => {
    const data = build('empty');
    expect(data.users.map((u) => u.id)).toEqual([USER]);
    expect(data.users[0].timeZone).toBe('Europe/Rome');
    expect(data.categoryGroups).toHaveLength(BOOTSTRAP_CATEGORY_GROUPS.length);
    expect(data.categories.every((c) => c.systemKey !== null)).toBe(true);
    expect(data.categories.find((c) => c.systemKey === 'GROCERIES')?.name).toBe(
      'Groceries',
    );
    expect(data.accounts).toEqual([]);
    expect(data.transactions).toEqual([]);
    expect(data.payees).toEqual([]);
  });
});

describe('minimal', () => {
  it('has one on-budget account with a starting balance and a ledger on bootstrap categories (BAL-5)', () => {
    const data = build('minimal');
    expect(data.accounts.map((a) => a.name)).toEqual(['Checking']);
    expect(
      data.transactions.filter((t) => t.kind === 'STARTING_BALANCE'),
    ).toHaveLength(1);
    expect(data.transactions.length).toBeGreaterThan(20);
    const ids = new Set(data.categories.map((c) => c.id));
    expect(
      data.transactions.every(
        (t) => t.categoryId === null || ids.has(t.categoryId),
      ),
    ).toBe(true);
    for (const table of [
      'payees',
      'rules',
      'importTemplates',
      'monthlyBudgets',
      'savingsGoals',
    ] as const) {
      expect(data[table]).toEqual([]);
    }
  });
});

describe('demo', () => {
  const data = build('demo');
  const account = (name: string) => data.accounts.find((a) => a.name === name)!;
  const category = (key: string) =>
    data.categories.find((c) => c.systemKey === key)!;
  const payee = (name: string) => data.payees.find((p) => p.name === name)!;
  const balance = (id: string) =>
    data.transactions
      .filter((t) => t.accountId === id)
      .reduce((s, t) => s + t.amount, 0);

  it('has on-budget and off-budget accounts, a debt (BAL-8) and a closed account at zero (BAL-9)', () => {
    expect(account('Checking').isOnBudget).toBe(true);
    expect(account('Brokerage').isOnBudget).toBe(false);
    const mortgage = account('Mortgage');
    expect(mortgage.type).toBe('LOAN');
    expect(mortgage.isOnBudget).toBe(false);
    expect(
      data.transactions.find(
        (t) => t.accountId === mortgage.id && t.kind === 'STARTING_BALANCE',
      )!.amount,
    ).toBe(-15_000_000);
    expect(balance(mortgage.id)).toBeLessThan(-14_000_000);
    expect(account('Old savings').closedAt).not.toBeNull();
    expect(balance(account('Old savings').id)).toBe(0);
  });

  it('has the history of GOL-10 on the goal account: transfers in, a withdrawal and interest', () => {
    const deposit = account('Deposit');
    const goal = data.savingsGoals.find((g) => g.name === 'Emergency fund')!;
    expect(goal.accountId).toBe(deposit.id);
    expect(goal.status).toBe('ACTIVE');
    expect(goal.activeAccountId).toBe(deposit.id);
    expect(goal.activeNameKey).toBe('emergency fund');
    const rows = data.transactions.filter(
      (t) => t.accountId === deposit.id && t.kind !== 'STARTING_BALANCE',
    );
    const transfersIn = rows.filter(
      (t) => t.kind === 'TRANSFER' && t.amount === 30_000,
    );
    expect(transfersIn).toHaveLength(12);
    expect(rows.filter((t) => t.amount === -100_000)).toHaveLength(1);
    expect(
      rows.filter(
        (t) => t.amount === 1_000 && t.categoryId === category('INTEREST').id,
      ),
    ).toHaveLength(4);
    // saving at a pace that is positive: the projection has something to extrapolate
    expect(rows.reduce((s, t) => s + t.amount, 0)).toBeGreaterThan(0);
    expect(balance(deposit.id)).toBeLessThan(goal.targetAmount);
  });

  it('has the withdrawal of GOL-10 in June', () => {
    const deposit = account('Deposit').id;
    const withdrawal = data.transactions.find(
      (t) => t.accountId === deposit && t.amount === -100_000,
    )!;
    expect(withdrawal.date.getUTCMonth()).toBe(5);
  });

  it('has eight payees whose default is Restaurants (CAT-4)', () => {
    const restaurants = category('RESTAURANTS').id;
    expect(
      data.payees.filter((p) => p.defaultCategoryId === restaurants),
    ).toHaveLength(8);
  });

  it('has the rules of RUL-5 and a big shop that rule 2 files under "Big shopping"', () => {
    const big = data.categories.find((c) => c.name === 'Big shopping')!;
    expect(big.systemKey).toBeNull();
    const rule2 = data.ruleActions.find((a) => a.categoryId === big.id)!;
    const amount = data.ruleConditions.find(
      (c) => c.ruleId === rule2.ruleId && c.field === 'AMOUNT',
    )!;
    expect(amount).toMatchObject({ operator: 'LESS_THAN', amount: -15_000 });
    const esselunga = payee('Esselunga').id;
    const shops = data.transactions.filter(
      (t) => t.payeeId === esselunga && t.amount < -15_000,
    );
    expect(shops.length).toBeGreaterThan(0);
    expect(shops.every((t) => t.categoryId === big.id)).toBe(true);
  });

  it('has a goal with a target date (GOL-12)', () => {
    const holidays = data.savingsGoals.find((g) =>
      g.name.startsWith('Holidays'),
    )!;
    expect(holidays.targetDate).not.toBeNull();
    expect(holidays.targetDate!.getTime()).toBeGreaterThan(TODAY.getTime());
  });

  it('has payees with a default category (D-13) and some without', () => {
    expect(payee('Esselunga').defaultCategoryId).toBe(category('GROCERIES').id);
    expect(payee('Trattoria da Mario').defaultCategoryId).toBe(
      category('RESTAURANTS').id,
    );
    expect(payee('Amazon').defaultCategoryId).toBeNull();
  });

  const conditionsOf = (ruleId: string) =>
    data.ruleConditions.filter((c) => c.ruleId === ruleId);
  const actionsOf = (ruleId: string) =>
    data.ruleActions.filter((a) => a.ruleId === ruleId);
  const ruleAt = (position: number) =>
    data.rules.find((r) => r.position === position)!;

  it('has the three rules of RUL-5, in order: rename, then the big shop, then the default', () => {
    expect(actionsOf(ruleAt(1).id)[0]).toMatchObject({
      type: 'SET_PAYEE',
      payeeId: payee('Esselunga').id,
    });
    expect(ruleAt(2).conditionsOp).toBe('ALL');
    expect(
      conditionsOf(ruleAt(2).id)
        .map((c) => c.field)
        .sort(),
    ).toEqual(['AMOUNT', 'PAYEE']);
    expect(actionsOf(ruleAt(3).id)[0]).toMatchObject({
      type: 'SET_CATEGORY',
      categoryId: category('GROCERIES').id,
    });
  });

  it('gives every row that came from a bank file an import hash, and no bank id (IMP-22)', () => {
    const imported = data.transactions.filter((t) => t.importedPayee !== null);
    expect(imported.length).toBeGreaterThan(100);
    expect(imported.every((t) => t.importHash !== null)).toBe(true);
    expect(imported.every((t) => t.bankId === null)).toBe(true);
  });

  it('has the same wordings of the bank in its templates (D-158)', () => {
    const [{ payeePrefixes, genericTexts }] = data.importTemplates;
    expect(payeePrefixes).toContain('PAGAMENTO POS');
    for (const template of data.importTemplates) {
      expect(template).toMatchObject({ payeePrefixes, genericTexts });
    }
  });

  it('has a rule with a regular expression, and one on the category of the bank, which some rows carry', () => {
    const operators = data.ruleConditions.map((c) => c.operator);
    expect(operators).toContain('MATCHES');
    const onBank = data.ruleConditions.find(
      (c) => c.field === 'BANK_CATEGORY',
    )!;
    expect(onBank.textValues).toEqual(['Carburante']);
    expect(data.transactions.some((t) => t.bankCategory === 'Carburante')).toBe(
      true,
    );
  });

  it('numbers the conditions of each rule from 0, in order', () => {
    for (const rule of data.rules) {
      const positions = conditionsOf(rule.id).map((c) => c.position);
      expect(positions).toEqual(positions.map((_, i) => i));
    }
  });

  it('has a rule that marks a transfer to Deposit (RUL-8, TRANSFER_TO) and one on an account (RUL-13)', () => {
    const deposit = account('Deposit').id;
    const transferRule = data.ruleActions.find(
      (a) => a.type === 'TRANSFER_TO',
    )!;
    expect(transferRule.accountId).toBe(deposit);
    const giroconto = data.ruleConditions.find(
      (c) => c.ruleId === transferRule.ruleId,
    )!;
    expect(giroconto).toMatchObject({
      field: 'DESCRIPTION',
      operator: 'CONTAINS',
      textValues: ['GIROCONTO'],
    });
    const onAccount = data.ruleConditions.find((c) => c.field === 'ACCOUNT')!;
    expect(
      data.ruleConditionReferences
        .filter((r) => r.conditionId === onAccount.id)
        .map((r) => r.accountId),
    ).toEqual([deposit]);
  });

  it('has material for the deletion of Restaurants (CAT-4 to CAT-6): transactions, budgets, payee defaults, rules, mappings', () => {
    const restaurants = category('RESTAURANTS').id;
    expect(
      data.transactions.filter((t) => t.categoryId === restaurants).length,
    ).toBeGreaterThan(20);
    expect(
      data.monthlyBudgets.filter((b) => b.categoryId === restaurants),
    ).toHaveLength(12);
    expect(
      data.payees.filter((p) => p.defaultCategoryId === restaurants).length,
    ).toBeGreaterThanOrEqual(3);
    expect(
      data.ruleActions.filter(
        (a) => a.type === 'SET_CATEGORY' && a.categoryId === restaurants,
      ),
    ).toHaveLength(3);
    expect(
      data.importTemplateMappings
        .filter((m) => m.categoryId === restaurants)
        .map((m) => m.bankCategory)
        .sort(),
    ).toEqual(['Bar', 'Ristoranti']);
  });

  it('has a template that serves two cards (IMP-5) and one with a booked value (IMP-18)', () => {
    const template = data.importTemplates.find(
      (t) => t.name === 'Fineco card',
    )!;
    expect(
      data.accounts
        .filter((a) => a.defaultImportTemplateId === template.id)
        .map((a) => a.name)
        .sort(),
    ).toEqual(['Card', 'Second card']);
    expect(template.matchWindowDays).toBe(3);
    expect(
      data.importTemplates.find((t) => t.name === 'Fineco account')!
        .bookedValue,
    ).toBe('Contabilizzato');
  });

  it('has a refund on a spending category (CAT-14) and the categorised transfer to the investment account (TRF-2)', () => {
    expect(
      data.transactions.some(
        (t) => t.amount === 3_000 && t.categoryId === category('CLOTHING').id,
      ),
    ).toBe(true);
    const brokerage = account('Brokerage').id;
    const out = data.transactions.find(
      (t) =>
        t.kind === 'TRANSFER' &&
        t.accountId === account('Checking').id &&
        t.transferId !== null &&
        data.transactions.find((o) => o.id === t.transferId)!.accountId ===
          brokerage,
    )!;
    expect(out.categoryId).toBe(category('INVESTMENTS').id);
  });

  it('has income only in the income group (CAT-13)', () => {
    const incomeGroup = data.categoryGroups.find((g) => g.isIncome)!;
    const salary = category('SALARY');
    expect(salary.groupId).toBe(incomeGroup.id);
    expect(
      toIsoDate(
        data.transactions.find((t) => t.categoryId === salary.id)!.date,
      ),
    ).toMatch(/^\d{4}-\d{2}-27$/);
  });
});

describe('edge', () => {
  const data = build('edge');
  const mine = <T extends { userId: string }>(rows: T[]) => forUser(rows, USER);
  const second = secondUserId(USER);
  const account = (name: string, userId = USER) =>
    data.accounts.find((a) => a.userId === userId && a.name === name)!;
  const txOf = (name: string, userId = USER) =>
    data.transactions.filter((t) => t.accountId === account(name, userId).id);
  const balance = (name: string) =>
    txOf(name).reduce((s, t) => s + t.amount, 0);

  it('has a "transfer to" action and an account condition on an account that can be deleted (RUL-8, RUL-13, GOL-8)', () => {
    const oldCard = account('Old card').id;
    const goalAccounts = new Set(
      mine(data.savingsGoals).map((g) => g.accountId),
    );
    expect(goalAccounts.has(oldCard)).toBe(false);
    const transfer = mine(data.ruleActions).find(
      (a) => a.type === 'TRANSFER_TO' && a.accountId === oldCard,
    );
    expect(transfer).toBeDefined();
    const onAccount = mine(data.ruleConditionReferences).some(
      (r) => r.accountId === oldCard,
    );
    expect(onAccount).toBe(true);
  });

  it('contains the whole of demo for the first user', () => {
    const demo = build('demo');
    for (const name of [
      'Checking',
      'Deposit',
      'Brokerage',
      'Mortgage',
      'Old savings',
    ]) {
      expect(account(name)).toBeDefined();
    }
    expect(mine(data.rules).length).toBeGreaterThanOrEqual(demo.rules.length);
  });

  it('renames a bootstrap category and keeps its systemKey, and drops another (CAT-8)', () => {
    const groceries = mine(data.categories).find(
      (c) => c.systemKey === 'GROCERIES',
    )!;
    expect(groceries.name).toBe('Supermarket');
    expect(
      mine(data.categories).some((c) => c.systemKey === 'ELECTRONICS'),
    ).toBe(false);
  });

  it('has an account that nets to exactly zero from 10, 20 and -30 (DM-3)', () => {
    expect(txOf('Penny').map((t) => t.amount)).toEqual([10, 20, -30]);
    expect(balance('Penny')).toBe(0);
  });

  it('has a payment at 00:30 on the first of a month (DM-1)', () => {
    const t = data.transactions.find((r) => r.time !== null)!;
    expect(t.date.getUTCDate()).toBe(1);
    expect(t.time!.toISOString()).toBe('1970-01-01T00:30:00.000Z');
  });

  it('has the same bank id on two accounts of a user, and for the other user (DM-4, DM-2)', () => {
    const withTx1 = mine(data.transactions).filter((t) => t.bankId === 'TX-1');
    expect(new Set(withTx1.map((t) => t.accountId)).size).toBe(2);
    expect(
      forUser(data.transactions, second).some((t) => t.bankId === 'TX-1'),
    ).toBe(true);
  });

  it('has uncategorised rows (CAT-3) and an imported payee without a payee (RUL-12)', () => {
    const regular = txOf('Checking').filter((t) => t.kind === 'REGULAR');
    expect(
      regular.some((t) => t.categoryId === null && t.payeeId === null),
    ).toBe(true);
    expect(
      regular.some(
        (t) => t.payeeId === null && t.importedPayee === 'BAR CENTRALE',
      ),
    ).toBe(true);
  });

  it('has one row dated after today (BAL-10), a manual entry: no bank writes it yet', () => {
    const future = data.transactions.filter(
      (t) => t.date.getTime() > TODAY.getTime(),
    );
    expect(future).toHaveLength(1);
    expect(future[0]).toMatchObject({
      userId: USER,
      notes: 'Addebito previsto',
      description: null,
      bankId: null,
      importHash: null,
    });
  });

  it('has two identical rows on a day with different hashes (IMP-9), and a manual entry with no bank id or hash (IMP-6, IMP-21)', () => {
    const twins = txOf('Checking').filter(
      (t) => t.description === 'BAR CENTRALE',
    );
    expect(twins).toHaveLength(2);
    expect(twins[0].amount).toBe(twins[1].amount);
    expect(twins[0].date).toEqual(twins[1].date);
    expect(twins[0].importHash).not.toBeNull();
    expect(twins[0].importHash).not.toBe(twins[1].importHash);
    expect(
      txOf('Card').some(
        (t) =>
          t.notes === 'Entered by hand' &&
          t.bankId === null &&
          t.importHash === null,
      ),
    ).toBe(true);
  });

  it('has a transfer out of the investment account with the income category on the on-budget side (TRF-6)', () => {
    const income = mine(data.categories).find(
      (c) => c.systemKey === 'INVESTMENT_INCOME',
    )!;
    const side = txOf('Checking').find(
      (t) => t.kind === 'TRANSFER' && t.categoryId === income.id,
    )!;
    expect(side.amount).toBe(100_000);
  });

  it('has a deletable account with only its starting balance, and one with a transfer to Checking (BAL-12)', () => {
    expect(txOf('Spare').map((t) => t.kind)).toEqual(['STARTING_BALANCE']);
    expect(txOf('Old card').some((t) => t.kind === 'TRANSFER')).toBe(true);
  });

  it('has a closed card with an uncategorised purchase and a closing transfer (BAL-9, BAL-16)', () => {
    const closed = account('Closed card');
    expect(closed.closedAt).not.toBeNull();
    expect(balance('Closed card')).toBe(0);
    expect(
      txOf('Closed card').some(
        (t) => t.kind === 'REGULAR' && t.categoryId === null,
      ),
    ).toBe(true);
  });

  it('has a rule with no actions (CAT-6) and a condition on a payee with no reference left (RUL-12)', () => {
    const noActions = mine(data.rules).filter(
      (r) => !data.ruleActions.some((a) => a.ruleId === r.id),
    );
    expect(noActions).toHaveLength(1);
    const payeeCondition = mine(data.ruleConditions).find(
      (c) =>
        c.field === 'PAYEE' &&
        !data.ruleConditionReferences.some((r) => r.conditionId === c.id),
    )!;
    expect(payeeCondition.operator).toBe('IS');
  });

  it('has the goals of GOL-4 and GOL-9 as the spec gives them', () => {
    const goal = (name: string, status: string) =>
      mine(data.savingsGoals).find(
        (g) => g.name === name && g.status === status,
      )!;
    // GOL-4: "New car" on "Car fund" with 2,000.00
    expect(goal('New car', 'PAUSED').accountId).toBe(account('Car fund').id);
    expect(balance('Car fund')).toBe(200_000);
    // GOL-9: an active "Emergency fund" on "Deposit", an archived "Holidays"
    // on "Holiday fund" that has no active goal
    expect(goal('Emergency fund', 'ACTIVE').accountId).toBe(
      account('Deposit').id,
    );
    const holidays = goal('Holidays', 'ARCHIVED');
    expect(holidays.accountId).toBe(account('Holiday fund').id);
    expect(holidays.activeAccountId).toBeNull();
    expect(
      mine(data.savingsGoals).filter(
        (g) => g.accountId === holidays.accountId && g.status !== 'ARCHIVED',
      ),
    ).toEqual([]);
  });

  it('has a manual entry of −50.00 "Fuel" on Checking for IMP-6, and two "BAR CENTRALE" rows of −1.20 for IMP-9', () => {
    const fuel = txOf('Checking').find((t) => t.notes === 'Fuel')!;
    expect(fuel).toMatchObject({
      amount: -5_000,
      bankId: null,
      importHash: null,
    });
    const bar = txOf('Checking').filter(
      (t) => t.description === 'BAR CENTRALE',
    );
    expect(bar.map((t) => t.amount)).toEqual([-120, -120]);
  });

  it('has a goal of every kind: reached, paused, archived next to an active one, overdue, unreachable, without history', () => {
    const goal = (name: string) =>
      data.savingsGoals.find((g) => g.userId === USER && g.name === name)!;
    // GOL-3, GOL-11
    expect(balance('Laptop fund')).toBeGreaterThanOrEqual(
      goal('New laptop').targetAmount,
    );
    // GOL-4
    expect(goal('New car').status).toBe('PAUSED');
    // GOL-9: same name, same account, one archived with null active columns
    const emergency = data.savingsGoals.filter(
      (g) => g.userId === USER && g.name === 'Emergency fund',
    );
    expect(emergency.map((g) => g.status).sort()).toEqual([
      'ACTIVE',
      'ARCHIVED',
    ]);
    expect(emergency.find((g) => g.status === 'ARCHIVED')).toMatchObject({
      activeAccountId: null,
      activeNameKey: null,
    });
    // GOL-13
    expect(goal('Old trip').targetDate!.getTime()).toBeLessThan(
      TODAY.getTime(),
    );
    expect(balance('Trip fund')).toBeLessThan(goal('Old trip').targetAmount);
    // GOL-5: it loses money every month
    const leaky = txOf('Leaky fund').filter(
      (t) => t.kind !== 'STARTING_BALANCE',
    );
    expect(leaky.length).toBeGreaterThan(6);
    expect(leaky.every((t) => t.amount < 0)).toBe(true);
    // GOL-6: only a starting balance
    expect(
      txOf('Fresh fund').filter((t) => t.kind !== 'STARTING_BALANCE'),
    ).toEqual([]);
  });

  describe('the second user (DM-2, DM-6, CAT-7, DM-1)', () => {
    it('is another user in another time zone, derived from the fixed one', () => {
      expect(data.users.map((u) => u.id)).toEqual([USER, second]);
      expect(data.users[0].timeZone).toBe('Europe/Rome');
      expect(data.users[1].timeZone).toBe('America/New_York');
    });

    it('has the same names and the same system keys, and no id in common', () => {
      const names = (userId: string) =>
        forUser(data.accounts, userId).map((a) => a.nameKey);
      expect(names(second).every((n) => names(USER).includes(n))).toBe(true);
      const keys = (userId: string) =>
        forUser(data.categories, userId).map((c) => c.systemKey);
      expect(keys(second).filter((k) => k === 'GROCERIES')).toHaveLength(1);
      expect(
        data.importTemplates.filter((t) => t.nameKey === 'fineco account'),
      ).toHaveLength(2);
      const ids = (userId: string) =>
        new Set(
          [
            ...forUser(data.accounts, userId),
            ...forUser(data.transactions, userId),
            ...forUser(data.categories, userId),
            ...forUser(data.payees, userId),
          ].map((r) => r.id),
        );
      expect([...ids(second)].filter((id) => ids(USER).has(id))).toEqual([]);
    });

    it('has a template without a header row that maps every optional column', () => {
      const template = data.importTemplates.find((t) => !t.columns.hasHeader)!;
      expect(template).toMatchObject({ startRow: 1, header: [] });
      expect(Object.keys(template.columns.fields).sort()).toEqual(
        Object.values(ImportField)
          .filter((field) => field !== ImportField.AMOUNT)
          .sort(),
      );
      expect(template.columns.filter).toBeDefined();
    });

    it('has a transfer, a template with a mapping and a default for its account, and rules with account and payee references', () => {
      const mineB = <T extends { userId: string }>(rows: T[]) =>
        forUser(rows, second);
      const transfers = mineB(data.transactions).filter(
        (t) => t.kind === 'TRANSFER',
      );
      expect(transfers).toHaveLength(2);
      expect(transfers[0].transferId).toBe(transfers[1].id);
      expect(transfers[1].transferId).toBe(transfers[0].id);
      expect(mineB(data.importTemplateMappings)).toHaveLength(1);
      expect(
        mineB(data.accounts).filter((a) => a.defaultImportTemplateId !== null),
      ).toHaveLength(1);
      expect(
        mineB(data.ruleActions)
          .map((a) => a.type)
          .sort((a, b) => (a < b ? -1 : 1)),
      ).toEqual(['SET_CATEGORY', 'SET_CATEGORY', 'SET_PAYEE', 'TRANSFER_TO']);
      expect(
        mineB(data.ruleConditionReferences).some((r) => r.accountId !== null),
      ).toBe(true);
    });

    it('has a payment at 23:30 on the last day of a month, whose month is the month booked (DM-1)', () => {
      const late = data.transactions.find(
        (t) => t.userId === second && t.time?.getUTCHours() === 23,
      )!;
      const next = new Date(late.date.getTime() + 86_400_000);
      expect(next.getUTCDate()).toBe(1);
    });

    it('has Restaurants with transactions, a budget and a rule that the first user cannot touch (CAT-7)', () => {
      const restaurants = forUser(data.categories, second).find(
        (c) => c.systemKey === 'RESTAURANTS',
      )!;
      expect(
        data.transactions.filter(
          (t) => t.userId === second && t.categoryId === restaurants.id,
        ).length,
      ).toBeGreaterThan(0);
      expect(
        data.monthlyBudgets.filter(
          (b) => b.userId === second && b.categoryId === restaurants.id,
        ),
      ).toHaveLength(1);
      expect(
        data.ruleActions.filter(
          (a) => a.userId === second && a.categoryId === restaurants.id,
        ),
      ).toHaveLength(1);
    });
  });
});

describe('the import templates of the profiles', () => {
  it.each(['demo', 'edge'] as const)(
    'of `%s` are all accepted by the route that creates one (#189)',
    (profile) => {
      const data = build(profile);
      expect(data.importTemplates.length).toBeGreaterThan(1);
      for (const template of data.importTemplates) {
        const { startRow, delimiter, bookedValue, ...rest } = template;
        const body = {
          ...rest,
          // The route takes no null: what a template does without is left out.
          startRow: startRow ?? undefined,
          delimiter: delimiter ?? undefined,
          bookedValue: bookedValue ?? undefined,
          categoryMappings: data.importTemplateMappings.filter(
            (mapping) => mapping.templateId === template.id,
          ),
        };
        const { error } = createImportTemplateSchema.safeParse(body);
        expect(error?.issues ?? [], template.name).toEqual([]);
      }
    },
  );
});
