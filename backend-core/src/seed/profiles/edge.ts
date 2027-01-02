import type { SystemKey } from '../../common/bootstrap-categories.js';
import {
  RuleActionType,
  RuleOperator,
  RuleConditionField,
  RuleConditionsOp,
  AccountType,
  SignConvention,
  GoalStatus,
} from '@prisma/client';
import type { SeedOptions } from '../args.js';
import { categoryLookup, UserBuilder } from '../builder.js';
import { mergeSeedData, type SeedData } from '../data.js';
import { SECOND_USER_TIME_ZONE, SEED_USER_TIME_ZONE } from '../constants.js';
import {
  addDays,
  addMonths,
  firstOfMonth,
  lastOfMonth,
  timeOfDay,
} from '../dates.js';
import { deriveId } from '../ids.js';
import { createRandom } from '../random.js';
import { populateDemo } from './demo.js';

/** The id of the second user of `edge`, derived from the fixed one (D-133). */
export function secondUserId(userId: string): string {
  return deriveId(userId, 'User', 'second');
}

/**
 * `edge`: the data a screen or a flow has to survive, on top of everything in
 * `demo`. Every element cites the spec example that justifies it; an element
 * without an example does not belong here (D-134).
 *
 * - The bootstrap is deformed (CAT-8): "Groceries" is renamed "Supermarket"
 *   and keeps its `systemKey`; "Electronics" is deleted.
 * - Accounts: one that nets to exactly zero (DM-3); a closed card with a
 *   purchase and a transfer that closed it (BAL-9, BAL-16); "Spare", opened
 *   and never used, deletable (BAL-12); "Old card", which Checking paid into
 *   with a transfer that a forced deletion turns into a regular transaction
 *   (BAL-12), and which the "transfer to" rule and the account condition of
 *   RUL-8 and RUL-13 point at; the accounts that carry the goals below, which cannot be deleted (GOL-8).
 * - Transactions: a payment at 00:30 on the first of the month (DM-1); the same
 *   bank id on two accounts (DM-4); rows with no category (CAT-3) and a row
 *   with an imported payee and no payee (RUL-12); a manual entry dated in the
 *   future (BAL-10); two identical rows on one day with different hashes (IMP-9); a
 *   manual entry that a later import may match (IMP-21); a transfer out
 *   of the investment account, income on the other side (TRF-6).
 * - Rules: one with no actions (CAT-6), one on a payee that no longer exists
 *   (RUL-12).
 * - Goals: reached (GOL-3, GOL-11), paused (GOL-4), archived next to an active
 *   one with the same name on the same account (GOL-9), overdue (GOL-13),
 *   unreachable (GOL-5) and without history (GOL-6).
 * - A second user, in another time zone, with the same names, the same keys
 *   and the same bank id as the first, to catch any leak between users
 *   (DM-2, DM-4, DM-6, CAT-7, DM-1).
 */
export function buildEdge(options: SeedOptions): SeedData {
  const first = new UserBuilder({
    userId: options.userId,
    timeZone: SEED_USER_TIME_ZONE,
    stamp: options.today,
  });
  first.user();
  const random = createRandom(options.seed);
  const demo = populateDemo(
    first,
    options,
    random,
    { rename: { GROCERIES: 'Supermarket' }, omit: ['ELECTRONICS'] },
    { shouldArchiveHolidays: true },
  );
  addEdgeCases(first, demo);

  const second = new UserBuilder({
    userId: secondUserId(options.userId),
    timeZone: SECOND_USER_TIME_ZONE,
    stamp: options.today,
  });
  second.user();
  populateSecondUser(second, options, createRandom(options.seed + 1));

  return mergeSeedData(first.build(), second.build());
}

type Demo = ReturnType<typeof populateDemo>;

function addEdgeCases(b: UserBuilder, demo: Demo): void {
  const { history, accounts } = demo;
  const { start, today } = history;
  const category: (key: SystemKey) => string = categoryLookup(
    demo.bootstrap.categories,
  );
  const { checking, card, brokerage } = accounts;

  // Every optional column of a template, on a file without a header row
  b.template({
    name: 'Savings export',
    startRow: 1,
    delimiter: ',',
    columns: {
      hasHeader: false,
      fields: {
        date: 1,
        time: 1,
        description: 2,
        payee: 3,
        notes: 4,
        in: 5,
        out: 6,
        fee: 7,
        currency: 8,
        bankCategory: 9,
        bankId: 10,
        bookingStatus: 11,
      },
      filter: { column: 12, value: 'Current' },
    },
    dateFormat: 'YYYY-MM-DD HH:mm:ss',
    decimalSeparator: '.',
    signConvention: SignConvention.IN_OUT,
    bookedValue: 'Completed',
    payeePrefixes: ['CARD PAYMENT'],
    genericTexts: ['SALARY'],
  });

  // DM-3: 0.10, then +0.20 and -0.30 on the same day: exactly 0.00
  const penny = b.account({
    name: 'Penny',
    type: AccountType.CASH,
    isOnBudget: true,
  });
  b.startingBalance(penny, start, 10);
  b.transaction({ accountId: penny, date: start, amount: 20 });
  b.transaction({ accountId: penny, date: start, amount: -30 });

  // DM-1: a payment at 00:30 on the first of a month is that day, wherever the server runs
  b.imported({
    accountId: checking,
    date: firstOfMonth(addMonths(today, -1)),
    time: timeOfDay(0, 30),
    amount: -1_850,
    categoryId: category('GROCERIES'),
    description: 'PAGAMENTO POS 00:30 PRIMO DEL MESE',
    importedPayee: '00:30 PRIMO DEL MESE',
  });

  // DM-4: the same bank id on two accounts of one user
  b.imported({
    accountId: checking,
    date: history.daysAgo(9),
    amount: -4_200,
    description: 'BANK ID ON CHECKING',
    importedPayee: 'BANK ID ON CHECKING',
    bankId: 'TX-1',
  });
  b.imported({
    accountId: card,
    date: history.daysAgo(9),
    amount: -4_200,
    description: 'BANK ID ON CARD',
    importedPayee: 'BANK ID ON CARD',
    bankId: 'TX-1',
  });

  // CAT-3: uncategorised; RUL-12: an imported payee with no payee
  b.imported({
    accountId: checking,
    date: history.daysAgo(8),
    amount: -990,
    description: 'PAGAMENTO POS KIOSK',
    importedPayee: 'KIOSK',
  });
  b.imported({
    accountId: checking,
    date: history.daysAgo(7),
    amount: -320,
    description: 'PAGAMENTO POS BAR CENTRALE',
    importedPayee: 'BAR CENTRALE',
  });

  // BAL-10: dated after today, so entered by hand: no bank writes it yet
  b.transaction({
    accountId: checking,
    date: addDays(today, 5),
    amount: -2_500,
    categoryId: category('UTILITIES'),
    notes: 'Addebito previsto',
  });

  // IMP-9: two identical rows in one file, told apart by their occurrence
  const twin = history.daysAgo(6);
  for (let occurrence = 1; occurrence <= 2; occurrence++) {
    b.imported({
      accountId: checking,
      date: twin,
      amount: -120,
      description: 'BAR CENTRALE',
      importedPayee: 'BAR CENTRALE',
    });
  }

  // IMP-6: a manual entry of the day before a bank row "PAGAMENTO POS ENI 1234"
  b.transaction({
    accountId: checking,
    date: history.daysAgo(12),
    amount: -5_000,
    categoryId: category('FUEL'),
    notes: 'Fuel',
  });

  // IMP-21: a manual entry, with no bank id and no hash, that a row of a file
  // may match; imported rows are never candidates (IMP-22)
  b.transaction({
    accountId: card,
    date: history.daysAgo(10),
    amount: -3_000,
    categoryId: category('RESTAURANTS'),
    notes: 'Entered by hand',
  });

  // TRF-6: out of the investment account, income on the on-budget side
  b.transfer({
    from: brokerage,
    to: checking,
    amount: 100_000,
    date: history.daysAgo(5),
    toCategoryId: category('INVESTMENT_INCOME'),
  });

  // BAL-12: an account opened and never used; one that Checking paid into
  const spare = b.account({
    name: 'Spare',
    type: AccountType.CHECKING,
    isOnBudget: true,
  });
  b.startingBalance(spare, start, 0);
  const oldCard = b.account({
    name: 'Old card',
    type: AccountType.CREDIT_CARD,
    isOnBudget: true,
  });
  b.startingBalance(oldCard, start, 0);
  b.transfer({
    from: checking,
    to: oldCard,
    amount: 10_000,
    date: addDays(start, 5),
  });

  // BAL-9, BAL-16: a closed card, one purchase left uncategorised, closed by a transfer
  // a month ago, and never so early that its purchase falls before the card opened
  const closedOn = new Date(
    Math.max(history.daysAgo(30).getTime(), addDays(start, 12).getTime()),
  );
  const closedCard = b.account({
    name: 'Closed card',
    type: AccountType.CREDIT_CARD,
    isOnBudget: true,
    closedAt: closedOn,
  });
  b.startingBalance(closedCard, start, 0);
  b.imported({
    accountId: closedCard,
    date: addDays(closedOn, -10),
    amount: -4_000,
    description: 'BOOKSHOP',
    importedPayee: 'BOOKSHOP',
  });
  b.transfer({
    from: checking,
    to: closedCard,
    amount: 4_000,
    date: closedOn,
    notes: 'Closing account',
  });

  // CAT-6, RUL-12: a rule that lost its actions; a condition on a deleted payee
  b.rule({
    conditionsOp: RuleConditionsOp.ALL,
    conditions: [
      {
        field: RuleConditionField.DESCRIPTION,
        operator: RuleOperator.CONTAINS,
        textValues: ['OLD SUBSCRIPTION'],
      },
    ],
    actions: [],
  });
  b.rule({
    conditionsOp: RuleConditionsOp.ALL,
    conditions: [
      {
        field: RuleConditionField.PAYEE,
        operator: RuleOperator.IS,
        payeeIds: [],
      },
    ],
    actions: [
      { type: RuleActionType.SET_CATEGORY, categoryId: category('BAR') },
    ],
  });

  // RUL-8, RUL-13: the demo rules point at Deposit, which carries a goal and
  // cannot be deleted (GOL-8). These point at "Old card", which can, so that
  // deleting an account has a rule to act on.
  b.rule({
    conditionsOp: RuleConditionsOp.ALL,
    conditions: [
      {
        field: RuleConditionField.DESCRIPTION,
        operator: RuleOperator.CONTAINS,
        textValues: ['OLD CARD'],
      },
    ],
    actions: [{ type: RuleActionType.TRANSFER_TO, accountId: oldCard }],
  });
  b.rule({
    conditionsOp: RuleConditionsOp.ALL,
    conditions: [
      {
        field: RuleConditionField.ACCOUNT,
        operator: RuleOperator.IS,
        accountIds: [oldCard],
      },
    ],
    actions: [
      { type: RuleActionType.SET_CATEGORY, categoryId: category('BANK_OTHER') },
    ],
  });

  // Goals, one account each (a goal that is not archived owns its account, GOL-9)
  const goalAccount = (name: string, opening: number): string => {
    const id = b.account({ name, type: AccountType.SAVINGS, isOnBudget: true });
    b.startingBalance(id, start, opening);
    return id;
  };
  // GOL-3, GOL-11: reached, and nothing is locked
  const laptopFund = goalAccount('Laptop fund', 60_000);
  b.goal({ name: 'New laptop', targetAmount: 50_000, accountId: laptopFund });
  // GOL-4: paused by hand
  const carFund = goalAccount('Car fund', 200_000);
  b.goal({
    name: 'New car',
    targetAmount: 1_500_000,
    accountId: carFund,
    status: GoalStatus.PAUSED,
  });
  // GOL-9: archived, with the name of an active goal on the same account
  b.goal(
    {
      name: 'Emergency fund',
      targetAmount: 500_000,
      accountId: accounts.deposit,
      status: GoalStatus.ARCHIVED,
    },
    '#archived',
  );
  // GOL-13: the target date has passed
  const tripFund = goalAccount('Trip fund', 100_000);
  b.goal({
    name: 'Old trip',
    targetAmount: 300_000,
    targetDate: addMonths(today, -1),
    accountId: tripFund,
  });
  // GOL-5: an account that loses money every month
  const leakyFund = goalAccount('Leaky fund', 90_000);
  for (const month of history.months) {
    const date = history.at(month, 20);
    if (date)
      b.imported({
        accountId: leakyFund,
        date,
        amount: -2_000,
        description: 'MONTHLY FEE',
        importedPayee: 'MONTHLY FEE',
      });
  }
  b.goal({ name: 'Buffer', targetAmount: 1_000_000, accountId: leakyFund });
  // GOL-6: nothing but a starting balance, so no history to project from
  const freshFund = goalAccount('Fresh fund', 1_000);
  b.goal({ name: 'First steps', targetAmount: 100_000, accountId: freshFund });
}

/**
 * The second user of `edge`: the names, the keys and the bank id of the first
 * (DM-2, DM-4), a Restaurants category with transactions, a budget and a rule
 * that a deletion by the first user must leave alone (CAT-7), one of every
 * reference between rows, so that a test can check that none crosses users
 * (DM-6), and a different time zone, so that "today" differs for part of the
 * day (DM-1).
 */
function populateSecondUser(
  b: UserBuilder,
  options: SeedOptions,
  random: ReturnType<typeof createRandom>,
): void {
  const { categories } = b.bootstrapCategories();
  const category: (key: SystemKey) => string = categoryLookup(categories);
  const start = firstOfMonth(
    addMonths(options.today, -Math.min(options.months, 3)),
  );
  const template = b.template({
    name: 'Fineco account',
    delimiter: ';',
    columns: {
      hasHeader: true,
      fields: {
        date: 'Data',
        description: 'Descrizione',
        amount: 'Importo',
        bankCategory: 'Categoria',
      },
    },
    dateFormat: 'DD/MM/YYYY',
    decimalSeparator: ',',
    signConvention: SignConvention.SIGNED,
    header: ['Data', 'Descrizione', 'Importo', 'Categoria'],
    payeePrefixes: ['PAGAMENTO POS'],
  });
  // DM-6: a mapping, with its template and its category
  b.mapping(template, 'Ristoranti', category('RESTAURANTS'));
  const checking = b.account({
    name: 'Checking',
    type: AccountType.CHECKING,
    isOnBudget: true,
    defaultImportTemplateId: template,
  });
  const deposit = b.account({
    name: 'Deposit',
    type: AccountType.SAVINGS,
    isOnBudget: true,
  });
  b.startingBalance(checking, start, 100_000);
  b.startingBalance(deposit, start, 50_000);
  const esselunga = b.payee('Esselunga', category('GROCERIES'));
  const trattoria = b.payee('Trattoria da Mario', category('RESTAURANTS'));
  b.imported({
    accountId: checking,
    date: addDays(start, 2),
    amount: -2_000,
    categoryId: category('GROCERIES'),
    payeeId: esselunga,
    description: 'PAGAMENTO POS ESSELUNGA',
    importedPayee: 'ESSELUNGA',
    bankId: 'TX-1',
  });
  for (let i = 0; i < 5; i++) {
    b.imported({
      accountId: checking,
      date: addDays(start, 3 + i),
      amount: -random.int(2_200, 6_500),
      categoryId: category('RESTAURANTS'),
      payeeId: trattoria,
      description: 'PAGAMENTO POS TRATTORIA DA MARIO',
      importedPayee: 'TRATTORIA DA MARIO',
    });
  }
  b.rule({
    conditionsOp: RuleConditionsOp.ALL,
    conditions: [
      {
        field: RuleConditionField.PAYEE,
        operator: RuleOperator.IS,
        payeeIds: [trattoria],
      },
    ],
    actions: [
      {
        type: RuleActionType.SET_CATEGORY,
        categoryId: category('RESTAURANTS'),
      },
    ],
  });
  // DM-6: the two ends of a transfer, the relation that points to its own table
  b.transfer({
    from: checking,
    to: deposit,
    amount: 10_000,
    date: addDays(start, 10),
  });
  // DM-6: a rule that marks a transfer and one on an account, with payee and account references
  b.rule({
    conditionsOp: RuleConditionsOp.ALL,
    conditions: [
      {
        field: RuleConditionField.DESCRIPTION,
        operator: RuleOperator.CONTAINS,
        textValues: ['GIROCONTO'],
      },
    ],
    actions: [
      { type: RuleActionType.TRANSFER_TO, accountId: deposit },
      { type: RuleActionType.SET_PAYEE, payeeId: esselunga },
    ],
  });
  b.rule({
    conditionsOp: RuleConditionsOp.ALL,
    conditions: [
      {
        field: RuleConditionField.ACCOUNT,
        operator: RuleOperator.IS,
        accountIds: [checking],
      },
      {
        field: RuleConditionField.PAYEE,
        operator: RuleOperator.IS,
        payeeIds: [esselunga],
      },
    ],
    actions: [
      { type: RuleActionType.SET_CATEGORY, categoryId: category('GROCERIES') },
    ],
  });
  // DM-1: a payment late on the last day of the previous month in New York,
  // which falls on the next month in UTC; its date and its month stay as booked
  b.imported({
    accountId: checking,
    date: lastOfMonth(addMonths(options.today, -1)),
    time: timeOfDay(23, 30),
    amount: -1_200,
    categoryId: category('RESTAURANTS'),
    payeeId: trattoria,
    description: 'PAGAMENTO POS TRATTORIA DA MARIO 23:30',
    importedPayee: 'TRATTORIA DA MARIO 23:30',
  });
  b.budget(category('RESTAURANTS'), start, { amount: 30_000 });
  // DM-2: the name of a goal of the first user
  b.goal({ name: 'Emergency fund', targetAmount: 500_000, accountId: deposit });
}
