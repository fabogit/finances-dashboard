import { parseArgs as parseNodeArgs } from 'node:util';
import { z } from 'zod';
import {
  DEFAULT_MONTHS,
  DEFAULT_SEED,
  MAX_MONTHS,
  MAX_SEED,
  MIN_MONTHS,
  SEED_PROFILES,
  SEED_USER_TIME_ZONE,
  type SeedProfile,
} from './constants.js';
import { parseIsoDate, todayInTimeZone } from './dates.js';

/** What the command line and the environment ask the generator to build. */
export interface SeedOptions {
  profile: SeedProfile;
  /** Seeds the pseudo-random numbers (D-132). */
  seed: number;
  /** How many months of history before today. */
  months: number;
  /** The day the data is built for: midnight UTC. */
  today: Date;
  /** The fixed user (D-133); the second user of `edge` derives from it. */
  userId: string;
}

/** An invalid command line or environment; its message has one line per problem. */
export class SeedArgsError extends Error {
  override name = 'SeedArgsError';
}

/** A whole number written in digits, so that "1.5", "-1" and "" are refused. */
const digits = (what: string) =>
  z.string().regex(/^\d+$/, `${what} must be a whole number`).transform(Number);

const optionsSchema = z.object({
  profile: z.enum(SEED_PROFILES, {
    error: `expected one of ${SEED_PROFILES.join(', ')}`,
  }),
  seed: digits('--seed')
    .refine((n) => n <= MAX_SEED, `--seed must be at most ${String(MAX_SEED)}`)
    .optional(),
  months: digits('--months')
    .refine(
      (n) => n >= MIN_MONTHS && n <= MAX_MONTHS,
      `--months must be from ${String(MIN_MONTHS)} to ${String(MAX_MONTHS)}`,
    )
    .optional(),
  today: z
    .string()
    .refine((text) => {
      try {
        parseIsoDate(text);
        return true;
      } catch {
        return false;
      }
    }, '--today must be a calendar date, YYYY-MM-DD')
    .optional(),
  FIXED_USER_ID: z
    .string({ error: 'is not set: copy it from a .env.*_example file' })
    .min(1, 'is not set: copy it from a .env.*_example file')
    .pipe(z.uuid('must be a UUID')),
});

/**
 * Reads `<profile> [--months N] [--seed N] [--today YYYY-MM-DD]` and
 * `FIXED_USER_ID` from the environment (an empty variable counts as unset, as
 * in D-124). `today` defaults to today in the time zone of the seed user
 * (D-30, D-132). Throws `SeedArgsError`: for an unknown option alone, otherwise
 * listing every problem of the values.
 */
export function parseArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  now: Date = new Date(),
): SeedOptions {
  let parsed;
  try {
    parsed = parseNodeArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        months: { type: 'string' },
        seed: { type: 'string' },
        today: { type: 'string' },
      },
    });
  } catch (error) {
    throw new SeedArgsError((error as Error).message);
  }

  const problems: string[] = [];
  if (parsed.positionals.length !== 1) {
    problems.push(
      `profile: expected exactly one of ${SEED_PROFILES.join(', ')}`,
    );
  }
  const result = optionsSchema.safeParse({
    profile: parsed.positionals[0],
    seed: parsed.values.seed,
    months: parsed.values.months,
    today: parsed.values.today,
    FIXED_USER_ID: env.FIXED_USER_ID,
  });
  if (!result.success) {
    for (const issue of result.error.issues) {
      const where = issue.path.join('.');
      // The profile problem is already reported when there is not exactly one
      if (
        where === ('profile' satisfies keyof SeedOptions) &&
        parsed.positionals.length !== 1
      )
        continue;
      problems.push(
        issue.message.startsWith('--')
          ? issue.message
          : `${where}: ${issue.message}`,
      );
    }
  }
  if (problems.length > 0 || !result.success) {
    throw new SeedArgsError(problems.join('\n'));
  }

  const { profile, seed, months, today, FIXED_USER_ID } = result.data;
  return {
    profile,
    seed: seed ?? DEFAULT_SEED,
    months: months ?? DEFAULT_MONTHS,
    today:
      today === undefined
        ? todayInTimeZone(SEED_USER_TIME_ZONE, now)
        : parseIsoDate(today),
    userId: FIXED_USER_ID,
  };
}
