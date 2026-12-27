/**
 * The 50/30/20 classification of a bootstrap category (D-62): the same three
 * values as `ExpenseType` in the Prisma schema, written here as literals so
 * that this file imports nothing and can be used by the seed generator and by
 * the application alike.
 */
export type BootstrapExpenseType = 'NEEDS' | 'WANTS' | 'SAVINGS';

/** A category created by the bootstrap of a user (D-28). */
export interface BootstrapCategory {
  /** Shown to the user, who can rename it: the `systemKey` stays (CAT-8). */
  readonly name: string;
  /**
   * Stable key that recognises the category after a rename or a translation.
   * Unique among the categories of a user; it protects nothing (D-28).
   */
  readonly systemKey: string;
  /** `undefined` means not classified (D-62). */
  readonly expenseType?: BootstrapExpenseType;
}

/** A category group created by the bootstrap of a user. */
export interface BootstrapGroup {
  readonly name: string;
  /** Its categories are income, for the budget and the analytics (D-74). */
  readonly isIncome: boolean;
  readonly categories: readonly BootstrapCategory[];
}

const GROUPS = [
  {
    name: 'Income',
    isIncome: true,
    categories: [
      { name: 'Salary', systemKey: 'SALARY' },
      { name: 'Investment income', systemKey: 'INVESTMENT_INCOME' },
      { name: 'Other income', systemKey: 'OTHER_INCOME' },
    ],
  },
  {
    name: 'Home',
    isIncome: false,
    categories: [
      { name: 'Rent', systemKey: 'RENT', expenseType: 'NEEDS' },
      { name: 'Utilities', systemKey: 'UTILITIES', expenseType: 'NEEDS' },
      { name: 'Internet', systemKey: 'INTERNET', expenseType: 'NEEDS' },
      { name: 'Furniture', systemKey: 'FURNITURE', expenseType: 'WANTS' },
      { name: 'Other', systemKey: 'HOME_OTHER' },
    ],
  },
  {
    name: 'Food',
    isIncome: false,
    categories: [
      { name: 'Groceries', systemKey: 'GROCERIES', expenseType: 'NEEDS' },
      { name: 'Restaurants', systemKey: 'RESTAURANTS', expenseType: 'WANTS' },
      { name: 'Bar', systemKey: 'BAR', expenseType: 'WANTS' },
      { name: 'Other', systemKey: 'FOOD_OTHER' },
    ],
  },
  {
    name: 'Car',
    isIncome: false,
    categories: [
      { name: 'Fuel', systemKey: 'FUEL', expenseType: 'NEEDS' },
      { name: 'Insurance', systemKey: 'CAR_INSURANCE', expenseType: 'NEEDS' },
      { name: 'Other', systemKey: 'CAR_OTHER' },
    ],
  },
  {
    name: 'Health',
    isIncome: false,
    categories: [
      { name: 'Medical', systemKey: 'MEDICAL', expenseType: 'NEEDS' },
      { name: 'Pharmacy', systemKey: 'PHARMACY', expenseType: 'NEEDS' },
      {
        name: 'Personal care',
        systemKey: 'PERSONAL_CARE',
        expenseType: 'WANTS',
      },
      { name: 'Other', systemKey: 'HEALTH_OTHER' },
    ],
  },
  {
    name: 'Leisure',
    isIncome: false,
    categories: [
      {
        name: 'Entertainment',
        systemKey: 'ENTERTAINMENT',
        expenseType: 'WANTS',
      },
      { name: 'Travel', systemKey: 'TRAVEL', expenseType: 'WANTS' },
      {
        name: 'Subscriptions',
        systemKey: 'SUBSCRIPTIONS',
        expenseType: 'WANTS',
      },
      { name: 'Other', systemKey: 'LEISURE_OTHER' },
    ],
  },
  {
    name: 'Shopping',
    isIncome: false,
    categories: [
      { name: 'Clothing', systemKey: 'CLOTHING', expenseType: 'WANTS' },
      { name: 'Electronics', systemKey: 'ELECTRONICS', expenseType: 'WANTS' },
      { name: 'Other', systemKey: 'SHOPPING_OTHER' },
    ],
  },
  {
    name: 'Savings',
    isIncome: false,
    categories: [
      { name: 'Investments', systemKey: 'INVESTMENTS', expenseType: 'SAVINGS' },
      { name: 'Interest', systemKey: 'INTEREST', expenseType: 'SAVINGS' },
      {
        name: 'Emergency fund',
        systemKey: 'EMERGENCY_FUND',
        expenseType: 'SAVINGS',
      },
    ],
  },
  {
    name: 'Bank',
    isIncome: false,
    categories: [
      { name: 'Fees', systemKey: 'BANK_FEES', expenseType: 'NEEDS' },
      { name: 'Taxes', systemKey: 'TAXES', expenseType: 'NEEDS' },
      { name: 'Other', systemKey: 'BANK_OTHER' },
    ],
  },
] as const satisfies readonly BootstrapGroup[];

/**
 * The `systemKey` of a category of the list: a key that is not in it does not
 * compile where this type is asked for.
 */
export type SystemKey =
  (typeof GROUPS)[number]['categories'][number]['systemKey'];

/**
 * The groups and categories every new user starts with (D-28, D-134, CAT-8).
 * This file defines the list (D-134): the names are the ones the examples of
 * the spec use ("Food › Groceries", "Bank › Fees", "Savings › Interest",
 * "Home › Other", "Car › Other"), in English like the rest of the product.
 *
 * - One income group; every other group is spending (D-74).
 * - `Other`, in every spending group except `Savings`, is where a transaction
 *   goes when nothing fits, and the category the specs use to talk about names
 *   that repeat across groups (CAT-12).
 * - `expenseType` is set where the 50/30/20 split is obvious (rent, utilities,
 *   groceries are needs; restaurants, travel, subscriptions are wants; saving
 *   and investing are savings) and left out elsewhere.
 * - `Savings` is a spending group: money moved there is not income, and
 *   `Interest` is the category of the interest a savings account credits.
 *
 * The seed generator creates this list for every profile; the application can
 * create it when it creates a user.
 */
export const BOOTSTRAP_CATEGORY_GROUPS: readonly BootstrapGroup[] = GROUPS;
