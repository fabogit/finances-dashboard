import type { SystemKey } from '../../common/bootstrap-categories.js';
import {
  GoalStatus,
  RuleActionType,
  RuleOperator,
  RuleConditionField,
  RuleConditionsOp,
  AccountType,
  SignConvention,
  ExpenseType,
} from '@prisma/client';
import type { SeedOptions } from '../args.js';
import {
  categoryLookup,
  UserBuilder,
  type BootstrapOptions,
  type BootstrapResult,
} from '../builder.js';
import type { SeedData } from '../data.js';
import { SEED_USER_TIME_ZONE } from '../constants.js';
import { addDays, addMonths, lastOfMonth } from '../dates.js';
import { createRandom, type Random } from '../random.js';
import { History } from './history.js';

/** What `populateDemo` created, for `edge` to build on. */
export interface DemoRefs {
  history: History;
  bootstrap: BootstrapResult;
  /** Account name → id. */
  accounts: Record<
    | 'checking'
    | 'deposit'
    | 'card'
    | 'secondCard'
    | 'cash'
    | 'holidayFund'
    | 'brokerage'
    | 'mortgage'
    | 'oldSavings',
    string
  >;
  /** Payee name → id. */
  payees: Record<string, string>;
  templates: { account: string; card: string };
}

/**
 * The accounts of `demo` and how they open, in cents. `Mortgage` is a debt
 * (BAL-8); `Old savings` is closed with its balance moved to `Checking` (BAL-9).
 */
const OPENING = {
  checking: 300_000,
  deposit: 500_000,
  card: 0,
  secondCard: 0,
  cash: 15_000,
  holidayFund: 0,
  brokerage: 800_000,
  mortgage: -15_000_000,
  oldSavings: 40_000,
} as const;

/**
 * Stands for the category the profile adds to the bootstrap ones, which has no
 * `systemKey` (CAT-8).
 */
const BIG_SHOPPING = 'BIG_SHOPPING';

/** The payees of `demo` and the bootstrap category each one defaults to (D-13). */
const PAYEES: readonly (readonly [string, SystemKey | null])[] = [
  ['Acme Srl', 'SALARY'],
  ['Immobiliare Rossi', 'RENT'],
  ['Enel Energia', 'UTILITIES'],
  ['TIM', 'INTERNET'],
  ['Esselunga', 'GROCERIES'],
  ['Coop', 'GROCERIES'],
  ['Trattoria da Mario', 'RESTAURANTS'],
  ['Pizzeria Napoli', 'RESTAURANTS'],
  ['Sushi Zen', 'RESTAURANTS'],
  // CAT-4: eight payees whose default is Restaurants; the other five are
  // known payees that the ledger of the demo does not use
  ['Osteria del Borgo', 'RESTAURANTS'],
  ['Hamburgeria Smash', 'RESTAURANTS'],
  ['Ristorante Wok', 'RESTAURANTS'],
  ['Trattoria Il Girasole', 'RESTAURANTS'],
  ['Kebab Istanbul', 'RESTAURANTS'],
  ['Bar Centrale', 'BAR'],
  ['Caffè Roma', null],
  ['Eni', 'FUEL'],
  ['Netflix', 'SUBSCRIPTIONS'],
  ['Amazon', null],
  ['Zalando', null],
];

/** What the invented bank writes before a name in the descriptions below (D-158). */
const BANK_PREFIXES: readonly string[] = [
  'PAGAMENTO POS',
  'ACCREDITO STIPENDIO',
  'ADDEBITO DIRETTO',
  'BONIFICO A FAVORE DI',
  'STORNO',
];

/**
 * How the bank names the category of a purchase, by the key of the user's:
 * the values that the mappings of the "Fineco account" template translate.
 */
const BANK_CATEGORIES: Readonly<Partial<Record<SystemKey, string>>> = {
  GROCERIES: 'Spesa supermercato',
  RESTAURANTS: 'Ristoranti',
  BAR: 'Bar',
  FUEL: 'Carburante',
};

/** What `edge` changes in the ordinary data of `demo`. */
export interface DemoOptions {
  /**
   * The goal on "Holiday fund" is archived and named "Holidays" (GOL-9),
   * instead of being the active "Holidays <year>" that GOL-12 projects.
   */
  shouldArchiveHolidays?: boolean;
}

/**
 * Fills a builder with the ordinary data of `demo` for one user: the bootstrap
 * categories, the accounts, the monthly ledger, the payees, the rules, the
 * import templates, the budgets and the goals. `edge` calls it too, with a
 * deformed bootstrap, and adds its extremes on top.
 */
export function populateDemo(
  b: UserBuilder,
  options: SeedOptions,
  random: Random,
  bootstrapOptions: BootstrapOptions = {},
  demoOptions: DemoOptions = {},
): DemoRefs {
  const history = new History(options.today, options.months);
  const { start } = history;
  const bootstrap = b.bootstrapCategories(bootstrapOptions);
  const bootstrapCategory = categoryLookup(bootstrap.categories);
  // RUL-5: a category of the user's own, next to the bootstrap ones
  const bigShopping = b.userCategory('Food', 'Big shopping', ExpenseType.NEEDS);
  const category = (key: SystemKey | typeof BIG_SHOPPING): string =>
    key === BIG_SHOPPING ? bigShopping : bootstrapCategory(key);

  // --- templates, accounts, payees -------------------------------------------
  const accountTemplate = b.template({
    name: 'Fineco account',
    delimiter: ';',
    columns: {
      hasHeader: true,
      fields: {
        date: 'Data',
        description: 'Descrizione',
        amount: 'Importo',
        bankCategory: 'Categoria',
        bookingStatus: 'Contabilizzazione',
      },
    },
    dateFormat: 'DD/MM/YYYY',
    decimalSeparator: ',',
    signConvention: SignConvention.SIGNED,
    bookedValue: 'Contabilizzato',
    matchWindowDays: 7,
    header: [
      'Data',
      'Descrizione',
      'Importo',
      'Categoria',
      'Contabilizzazione',
    ],
    payeePrefixes: [...BANK_PREFIXES],
  });
  const cardTemplate = b.template({
    name: 'Fineco card',
    delimiter: ';',
    columns: {
      hasHeader: true,
      fields: {
        date: 'Data operazione',
        description: 'Descrizione',
        amount: 'Importo',
        bankCategory: 'Categoria',
      },
    },
    dateFormat: 'DD/MM/YYYY',
    decimalSeparator: ',',
    signConvention: SignConvention.SIGNED_FLIPPED,
    matchWindowDays: 3,
    header: ['Data operazione', 'Descrizione', 'Importo', 'Categoria'],
    payeePrefixes: [...BANK_PREFIXES],
  });
  // CAT-15: the bank's "Ristoranti" and "Bar" both map to Restaurants.
  b.mapping(accountTemplate, 'Spesa supermercato', category('GROCERIES'));
  b.mapping(accountTemplate, 'Ristoranti', category('RESTAURANTS'));
  b.mapping(accountTemplate, 'Bar', category('RESTAURANTS'));
  b.mapping(accountTemplate, 'Carburante', category('FUEL'));

  const open = (
    name: string,
    type: Parameters<UserBuilder['account']>[0]['type'],
    isOnBudget: boolean,
    key: keyof typeof OPENING,
    extra: Partial<Parameters<UserBuilder['account']>[0]> = {},
  ): string => {
    const id = b.account({
      name,
      type,
      isOnBudget,
      institution: 'Fineco',
      ...extra,
    });
    b.startingBalance(id, start, OPENING[key]);
    return id;
  };
  const checking = open('Checking', AccountType.CHECKING, true, 'checking', {
    defaultImportTemplateId: accountTemplate,
  });
  const deposit = open('Deposit', AccountType.SAVINGS, true, 'deposit');
  // IMP-5: one template serves two cards.
  const card = open('Card', AccountType.CREDIT_CARD, true, 'card', {
    defaultImportTemplateId: cardTemplate,
  });
  const secondCard = open(
    'Second card',
    AccountType.CREDIT_CARD,
    true,
    'secondCard',
    {
      defaultImportTemplateId: cardTemplate,
    },
  );
  const cash = open('Cash', AccountType.CASH, true, 'cash', {
    institution: undefined,
  });
  const holidayFund = open(
    'Holiday fund',
    AccountType.SAVINGS,
    true,
    'holidayFund',
  );
  const brokerage = open(
    'Brokerage',
    AccountType.INVESTMENT,
    false,
    'brokerage',
  );
  const mortgage = open('Mortgage', AccountType.LOAN, false, 'mortgage');
  const closedAt = new Date(
    Math.min(addDays(start, 60).getTime(), history.daysAgo(1).getTime()),
  );
  const oldSavings = open(
    'Old savings',
    AccountType.SAVINGS,
    true,
    'oldSavings',
    {
      closedAt,
    },
  );

  const payees: Record<string, string> = {};
  for (const [name, key] of PAYEES) {
    payees[name] = b.payee(name, key ? category(key) : undefined);
  }

  // --- the ledger, month by month --------------------------------------------
  const purchase = (
    accountId: string,
    month: Date,
    day: number,
    payeeName: string,
    key: SystemKey,
    min: number,
    max: number,
    monthly: Map<string, number>,
  ): void => {
    const date = history.at(month, day);
    if (!date) return;
    const amount = -random.int(min, max);
    b.imported({
      accountId,
      date,
      amount,
      categoryId: category(key),
      payeeId: payees[payeeName],
      description: `PAGAMENTO POS ${payeeName.toUpperCase()} MILANO`,
      importedPayee: `${payeeName.toUpperCase()} MILANO`,
      bankCategory: BANK_CATEGORIES[key],
    });
    monthly.set(accountId, (monthly.get(accountId) ?? 0) + amount);
  };

  // GOL-10: the withdrawal is in June, or in the sixth month of a history
  // that has no June
  const june = history.months.findIndex((m) => m.getUTCMonth() === 5);
  const withdrawalIndex =
    june >= 0 ? june : Math.min(5, history.months.length - 1);
  history.months.forEach((month, index) => {
    const spent = new Map<string, number>();
    const on = (day: number) => history.at(month, day);

    const salary = on(27);
    if (salary) {
      b.imported({
        accountId: checking,
        date: salary,
        amount: 320_000,
        categoryId: category('SALARY'),
        payeeId: payees['Acme Srl'],
        description: 'ACCREDITO STIPENDIO ACME SRL',
        importedPayee: 'ACME SRL',
      });
    }
    const rent = on(5);
    if (rent) {
      b.imported({
        accountId: checking,
        date: rent,
        amount: -75_000,
        categoryId: category('RENT'),
        payeeId: payees['Immobiliare Rossi'],
        description: 'BONIFICO A FAVORE DI IMMOBILIARE ROSSI',
        importedPayee: 'IMMOBILIARE ROSSI',
      });
    }
    const bill = on(12);
    if (bill) {
      b.imported({
        accountId: checking,
        date: bill,
        amount: -random.int(6_000, 11_000),
        categoryId: category('UTILITIES'),
        payeeId: payees['Enel Energia'],
        description: 'ADDEBITO DIRETTO ENEL ENERGIA',
        importedPayee: 'ENEL ENERGIA',
      });
    }
    const internet = on(10);
    if (internet) {
      b.imported({
        accountId: checking,
        date: internet,
        amount: -2_990,
        categoryId: category('INTERNET'),
        payeeId: payees['TIM'],
        description: 'ADDEBITO DIRETTO TIM',
        importedPayee: 'TIM',
      });
    }
    const fees = on(1);
    if (fees) {
      b.imported({
        accountId: checking,
        date: fees,
        amount: -250,
        categoryId: category('BANK_FEES'),
        description: 'CANONE CONTO',
        importedPayee: 'CANONE CONTO',
      });
    }

    const groceryShops = random.int(5, 8);
    for (let i = 0; i < groceryShops; i++) {
      purchase(
        random.isHit(0.6) ? card : checking,
        month,
        random.int(1, 28),
        random.pick(['Esselunga', 'Coop']),
        'GROCERIES',
        1_500,
        9_500,
        spent,
      );
    }
    // RUL-5: every third month, a big shop of 180.00 that rule 2 files under
    // "Big shopping" (no random number, so the rest of the ledger stays as is)
    const bigShop = index % 3 === 1 ? on(20) : undefined;
    if (bigShop) {
      b.imported({
        accountId: card,
        date: bigShop,
        amount: -18_000,
        categoryId: category(BIG_SHOPPING),
        payeeId: payees['Esselunga'],
        description: 'PAGAMENTO POS ESSELUNGA MILANO',
        importedPayee: 'ESSELUNGA MILANO',
        bankCategory: BANK_CATEGORIES.GROCERIES,
      });
      spent.set(card, (spent.get(card) ?? 0) + -18_000);
    }
    const meals = random.int(2, 4);
    for (let i = 0; i < meals; i++) {
      purchase(
        card,
        month,
        random.int(1, 28),
        random.pick(['Trattoria da Mario', 'Pizzeria Napoli', 'Sushi Zen']),
        'RESTAURANTS',
        2_200,
        6_500,
        spent,
      );
    }
    const coffees = random.int(2, 5);
    for (let i = 0; i < coffees; i++) {
      purchase(
        cash,
        month,
        random.int(1, 28),
        'Bar Centrale',
        'BAR',
        120,
        450,
        spent,
      );
    }
    const refuels = random.int(1, 2);
    for (let i = 0; i < refuels; i++) {
      purchase(
        card,
        month,
        random.int(1, 28),
        'Eni',
        'FUEL',
        4_000,
        7_000,
        spent,
      );
    }
    purchase(card, month, 15, 'Netflix', 'SUBSCRIPTIONS', 1_299, 1_299, spent);
    if (random.isHit(0.5)) {
      purchase(
        secondCard,
        month,
        random.int(1, 28),
        'Amazon',
        'SHOPPING_OTHER',
        1_500,
        8_000,
        spent,
      );
    }
    if (index === Math.min(1, history.months.length - 1)) {
      // CAT-14: a refund on a spending category is not income
      purchase(card, month, 5, 'Zalando', 'CLOTHING', 8_000, 8_000, spent);
      const refund = on(10);
      if (refund) {
        b.imported({
          accountId: card,
          date: refund,
          amount: 3_000,
          categoryId: category('CLOTHING'),
          payeeId: payees['Zalando'],
          description: 'STORNO ZALANDO',
          importedPayee: 'ZALANDO',
          notes: 'Refund',
        });
        spent.set(card, (spent.get(card) ?? 0) + 3_000);
      }
    }

    // GOL-10: interest every quarter, one withdrawal, a transfer in every month
    if (index % 3 === 2) {
      const interest = on(28);
      if (interest) {
        b.imported({
          accountId: deposit,
          date: interest,
          amount: 1_000,
          categoryId: category('INTEREST'),
          description: 'INTERESSI ATTIVI',
          importedPayee: 'INTERESSI ATTIVI',
        });
      }
    }
    if (index === withdrawalIndex) {
      const withdrawal = on(20);
      if (withdrawal) {
        b.imported({
          accountId: deposit,
          date: withdrawal,
          amount: -100_000,
          categoryId: category('CAR_OTHER'),
          notes: 'Car repair',
          description: 'PRELIEVO',
          importedPayee: 'PRELIEVO',
        });
      }
    }
    if (index === Math.max(history.months.length - 2, 0) && index > 0) {
      const revaluation = on(15);
      if (revaluation)
        b.adjustment(brokerage, revaluation, 35_000, 'Revaluation');
    }

    // The transfers of the month (TRF-1: none on-budget to on-budget carries a
    // category; TRF-2: to an off-budget account does, on the on-budget side)
    const payDay = on(28);
    if (payDay) {
      b.transfer({ from: checking, to: deposit, amount: 30_000, date: payDay });
      b.transfer({
        from: checking,
        to: holidayFund,
        amount: 10_000,
        date: payDay,
      });
      b.transfer({ from: checking, to: cash, amount: 10_000, date: payDay });
      b.transfer({
        from: checking,
        to: brokerage,
        amount: 20_000,
        date: payDay,
        fromCategoryId: category('INVESTMENTS'),
      });
      b.transfer({
        from: checking,
        to: mortgage,
        amount: 70_000,
        date: payDay,
        fromCategoryId: category('HOME_OTHER'),
      });
      for (const [cardId, total] of spent) {
        if (cardId !== card && cardId !== secondCard) continue;
        if (total < 0) {
          b.transfer({
            from: checking,
            to: cardId,
            amount: -total,
            date: payDay,
            notes: 'Card payment',
          });
        }
      }
    }
  });

  // BAL-9: closing "Old savings" moves its balance to "Checking"
  b.transfer({
    from: oldSavings,
    to: checking,
    amount: OPENING.oldSavings,
    date: closedAt,
    notes: 'Closing account',
  });

  // --- rules (RUL-5, RUL-8, RUL-12, RUL-13, CAT-4) -----------------------------
  const esselunga = payees['Esselunga'];
  const barCentrale = payees['Bar Centrale'];
  const caffeRoma = payees['Caffè Roma'];
  b.rule({
    conditionsOp: RuleConditionsOp.ALL,
    conditions: [
      {
        field: RuleConditionField.IMPORTED_PAYEE,
        operator: RuleOperator.CONTAINS,
        textValues: ['ESSELUNGA'],
      },
    ],
    actions: [{ type: RuleActionType.SET_PAYEE, payeeId: esselunga }],
  });
  b.rule({
    conditionsOp: RuleConditionsOp.ALL,
    conditions: [
      {
        field: RuleConditionField.PAYEE,
        operator: RuleOperator.IS,
        payeeIds: [esselunga],
      },
      {
        field: RuleConditionField.AMOUNT,
        operator: RuleOperator.LESS_THAN,
        amount: -15_000,
      },
    ],
    actions: [
      { type: RuleActionType.SET_CATEGORY, categoryId: category(BIG_SHOPPING) },
    ],
  });
  b.rule({
    conditionsOp: RuleConditionsOp.ALL,
    conditions: [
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
  b.rule({
    conditionsOp: RuleConditionsOp.ALL,
    conditions: [
      {
        field: RuleConditionField.DESCRIPTION,
        operator: RuleOperator.CONTAINS,
        textValues: ['GIROCONTO'],
      },
    ],
    actions: [{ type: RuleActionType.TRANSFER_TO, accountId: deposit }],
  });
  b.rule({
    conditionsOp: RuleConditionsOp.ALL,
    conditions: [
      {
        field: RuleConditionField.ACCOUNT,
        operator: RuleOperator.IS,
        accountIds: [deposit],
      },
    ],
    actions: [
      { type: RuleActionType.SET_CATEGORY, categoryId: category('INTEREST') },
    ],
  });
  b.rule({
    conditionsOp: RuleConditionsOp.ANY,
    conditions: [
      {
        field: RuleConditionField.DESCRIPTION,
        operator: RuleOperator.CONTAINS,
        textValues: ['NETFLIX'],
      },
      {
        field: RuleConditionField.DESCRIPTION,
        operator: RuleOperator.CONTAINS,
        textValues: ['SPOTIFY'],
      },
    ],
    actions: [
      {
        type: RuleActionType.SET_CATEGORY,
        categoryId: category('SUBSCRIPTIONS'),
      },
    ],
  });
  for (const word of ['TRATTORIA', 'PIZZERIA', 'SUSHI']) {
    b.rule({
      conditionsOp: RuleConditionsOp.ALL,
      conditions: [
        {
          field: RuleConditionField.IMPORTED_PAYEE,
          operator: RuleOperator.STARTS_WITH,
          textValues: [word],
        },
      ],
      actions: [
        {
          type: RuleActionType.SET_CATEGORY,
          categoryId: category('RESTAURANTS'),
        },
      ],
    });
  }
  b.rule({
    conditionsOp: RuleConditionsOp.ALL,
    conditions: [
      {
        field: RuleConditionField.IMPORTED_PAYEE,
        operator: RuleOperator.CONTAINS,
        textValues: ['BAR CENT'],
      },
    ],
    actions: [{ type: RuleActionType.SET_PAYEE, payeeId: barCentrale }],
  });
  b.rule({
    conditionsOp: RuleConditionsOp.ALL,
    conditions: [
      {
        field: RuleConditionField.PAYEE,
        operator: RuleOperator.IS,
        payeeIds: [barCentrale],
      },
    ],
    actions: [
      { type: RuleActionType.SET_CATEGORY, categoryId: category('BAR') },
    ],
  });
  b.rule({
    conditionsOp: RuleConditionsOp.ALL,
    conditions: [
      {
        field: RuleConditionField.PAYEE,
        operator: RuleOperator.ONE_OF,
        payeeIds: [barCentrale, caffeRoma],
      },
    ],
    actions: [{ type: RuleActionType.SET_NOTES, notes: 'Breakfast' }],
  });
  // RUL-9: a regular expression, and a rule on the bank's own category
  b.rule({
    conditionsOp: RuleConditionsOp.ALL,
    conditions: [
      {
        field: RuleConditionField.DESCRIPTION,
        operator: RuleOperator.MATCHES,
        textValues: ['^ADDEBITO (DIRETTO|SDD) .*(ENERGIA|GAS)'],
      },
    ],
    actions: [
      { type: RuleActionType.SET_CATEGORY, categoryId: category('UTILITIES') },
    ],
  });
  b.rule({
    conditionsOp: RuleConditionsOp.ALL,
    conditions: [
      {
        field: RuleConditionField.BANK_CATEGORY,
        operator: RuleOperator.IS,
        textValues: ['Carburante'],
      },
    ],
    actions: [
      { type: RuleActionType.SET_CATEGORY, categoryId: category('FUEL') },
    ],
  });

  // --- budgets (CAT-4, BUD-3, BUD-8) and goals (GOL-10, GOL-12) --------------------
  const budgeted = history.months.slice(-12);
  for (const month of budgeted) {
    b.budget(category('RESTAURANTS'), month, { amount: 30_000 });
  }
  const current = history.months[history.months.length - 1];
  b.budget(category('GROCERIES'), current, { percentOfIncome: 1_250 });
  b.budget(category('SALARY'), current, { amount: 320_000 });

  b.goal({
    name: 'Emergency fund',
    targetAmount: 1_000_000,
    accountId: deposit,
  });
  const targetDate = lastOfMonth(addMonths(options.today, 6));
  b.goal({
    name: demoOptions.shouldArchiveHolidays
      ? 'Holidays'
      : `Holidays ${String(targetDate.getUTCFullYear())}`,
    targetAmount: 300_000,
    targetDate,
    accountId: holidayFund,
    status: demoOptions.shouldArchiveHolidays
      ? GoalStatus.ARCHIVED
      : GoalStatus.ACTIVE,
  });

  return {
    history,
    bootstrap,
    accounts: {
      checking,
      deposit,
      card,
      secondCard,
      cash,
      holidayFund,
      brokerage,
      mortgage,
      oldSavings,
    },
    payees,
    templates: { account: accountTemplate, card: cardTemplate },
  };
}

/**
 * `demo`: a believable year of one person's finances, and the dataset of the
 * public demo. On-budget accounts (Checking, Deposit, Card, Second card,
 * Cash, Holiday fund), off-budget ones (Brokerage, a Mortgage as a negative
 * LOAN, BAL-8), and a closed one whose balance went to Checking (BAL-9). Each
 * month: salary, rent, bills, groceries, restaurants, fuel, a subscription,
 * the credit card payments (TRF-1) and the transfers to the savings, the
 * investment (TRF-2) and the mortgage. Payees with a default category (D-13),
 * rules with conditions, references and actions, among them the chain of RUL-5,
 * "transfer to" (RUL-8) and a condition on an account (RUL-13), two import
 * templates with the bank-category mappings of CAT-15, twelve budgets on
 * Restaurants (CAT-4), and two goals: "Emergency fund" whose account has the
 * history of GOL-10, so that its projection succeeds, and "Holidays" with a
 * target date (GOL-12). `--months` sets how many months of history; the goal
 * projection reads the last twelve.
 */
export function buildDemo(options: SeedOptions): SeedData {
  const b = new UserBuilder({
    userId: options.userId,
    timeZone: SEED_USER_TIME_ZONE,
    stamp: options.today,
  });
  b.user();
  populateDemo(b, options, createRandom(options.seed));
  return b.build();
}
