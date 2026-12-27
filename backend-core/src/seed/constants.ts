/**
 * The profiles of the seed generator, from the least to the most data
 * (documents/development/seed.md). Each profile is built by its own module in
 * `profiles/`, whose JSDoc says what it contains and why.
 */
export const SeedProfile = {
  EMPTY: 'empty',
  MINIMAL: 'minimal',
  DEMO: 'demo',
  EDGE: 'edge',
} as const;

/** Every profile, in that order: what the command accepts. */
export const SEED_PROFILES = [
  SeedProfile.EMPTY,
  SeedProfile.MINIMAL,
  SeedProfile.DEMO,
  SeedProfile.EDGE,
] as const;

/** The name of a profile. */
export type SeedProfile = (typeof SEED_PROFILES)[number];

/** `--seed` when none is given: any fixed number would do, 1 is the shortest. */
export const DEFAULT_SEED = 1;

/** The largest `--seed`: the generator takes a 32-bit unsigned integer. */
export const MAX_SEED = 2 ** 32 - 1;

/**
 * `--months` when none is given: a year, the window of the goal projection
 * (D-108, GOL-10), so the `demo` goals have the history the projection reads.
 */
export const DEFAULT_MONTHS = 12;

/** The least history `--months` accepts: the current month and one before. */
export const MIN_MONTHS = 1;

/** The most history `--months` accepts: five years, thousands of rows. */
export const MAX_MONTHS = 60;

/**
 * The time zone of the seed user: the default of `User.timeZone` (D-30), which
 * also decides what "today" is when `--today` is not given.
 */
export const SEED_USER_TIME_ZONE = 'Europe/Rome';

/**
 * The time zone of the second user of `edge`: hours behind UTC, so that
 * "today" differs from the first user's for part of the day (DM-1, D-30).
 */
export const SECOND_USER_TIME_ZONE = 'America/New_York';

/** The only currency of the MVP (D-07, D-59). */
export const SEED_CURRENCY = 'EUR';

/**
 * The date the example bank files and their test refer to: the files have
 * fixed dates, so they match `demo` only when it is built for this day
 * (`--today 2026-12-03 --seed 1 --months 12`).
 */
export const FIXTURE_TODAY = '2026-12-03';
