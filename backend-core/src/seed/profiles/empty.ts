import { UserBuilder } from '../builder.js';
import type { SeedData } from '../data.js';
import { SEED_USER_TIME_ZONE } from '../constants.js';
import type { SeedOptions } from '../args.js';

/**
 * `empty`: a user who has just signed up and nothing else: the `User` and the
 * bootstrap groups and categories with their `systemKey` (D-28, D-134, CAT-8),
 * what a new user starts with; the application does not create users yet. No
 * account, payee, rule, template, budget or goal. For starting the
 * application on a database that is not empty, and as the base of a manual
 * walk-through. `--months` and `--seed` change nothing here.
 */
export function buildEmpty(options: SeedOptions): SeedData {
  const b = new UserBuilder({
    userId: options.userId,
    timeZone: SEED_USER_TIME_ZONE,
    stamp: options.today,
  });
  b.user();
  b.bootstrapCategories();
  return b.build();
}
