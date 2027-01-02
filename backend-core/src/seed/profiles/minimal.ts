import { AccountType } from '@prisma/client';
import type { SeedOptions } from '../args.js';
import { categoryLookup, UserBuilder } from '../builder.js';
import type { SeedData } from '../data.js';
import { SEED_USER_TIME_ZONE } from '../constants.js';
import { createRandom } from '../random.js';
import { History } from './history.js';

/**
 * `minimal`: the smallest dataset that gives a balance and a month of
 * spending to look at: one on-budget account, "Checking", opened with a
 * starting balance (BAL-5), and for each month a salary, the rent, a bill and a
 * few purchases on the bootstrap categories, all imported from a file without a
 * template. No payee, rule, template, budget or goal. For a first look at a
 * screen and for tests that need only a ledger.
 */
export function buildMinimal(options: SeedOptions): SeedData {
  const b = new UserBuilder({
    userId: options.userId,
    timeZone: SEED_USER_TIME_ZONE,
    stamp: options.today,
  });
  const random = createRandom(options.seed);
  const history = new History(options.today, options.months);

  b.user();
  const { categories } = b.bootstrapCategories();
  const category = categoryLookup(categories);
  const checking = b.account({
    name: 'Checking',
    type: AccountType.CHECKING,
    isOnBudget: true,
  });
  b.startingBalance(checking, history.start, 250_000);

  for (const month of history.months) {
    const spend = (
      day: number,
      key: string,
      min: number,
      max: number,
      description: string,
    ) => {
      const date = history.at(month, day);
      if (date) {
        b.imported({
          accountId: checking,
          date,
          amount: -random.int(min, max),
          categoryId: category(key),
          description,
          importedPayee: description,
        });
      }
    };
    const salary = history.at(month, 27);
    if (salary) {
      b.imported({
        accountId: checking,
        date: salary,
        amount: 220_000,
        categoryId: category('SALARY'),
        description: 'SALARY',
        importedPayee: 'SALARY',
      });
    }
    spend(5, 'RENT', 70_000, 70_000, 'RENT');
    spend(12, 'UTILITIES', 6_000, 11_000, 'ELECTRICITY BILL');
    for (const day of [3, 11, 19, 25]) {
      spend(day + random.int(0, 2), 'GROCERIES', 2_500, 9_500, 'GROCERIES');
    }
    spend(14 + random.int(0, 8), 'RESTAURANTS', 2_500, 6_500, 'RESTAURANT');
  }
  return b.build();
}
