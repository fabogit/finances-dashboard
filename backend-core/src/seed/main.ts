import { pathToFileURL } from 'node:url';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { parseArgs, SeedArgsError } from './args.js';
import { SEED_PROFILES } from './constants.js';
import { toIsoDate } from './dates.js';
import { buildProfile } from './profiles/index.js';
import { assertValid } from './validate.js';
import {
  SeedDatabaseNotEmptyError,
  SeedSchemaMissingError,
  writeSeed,
} from './write.js';

/** Where `run` talks to the world: a test passes its own, and a fixed clock. */
export interface RunIo {
  log(line: string): void;
  error(line: string): void;
  /** The moment "today" is read from when `--today` is not given. */
  now?: Date;
}

const USAGE = `Usage: seed <${SEED_PROFILES.join('|')}> [--months N] [--seed N] [--today YYYY-MM-DD]
Reads DATABASE_URL and FIXED_USER_ID from the environment (documents/development/seed.md).`;

const consoleIo: RunIo = {
  log: (line) => {
    console.log(line);
  },
  error: (line) => {
    console.error(line);
  },
};

/**
 * Builds a profile and writes it to the database of `DATABASE_URL` with the
 * generator's own Prisma client, outside the per-user extension of the
 * application (D-131). Returns the exit code: 0 done, 1 the database refused
 * or was not ready, 2 a wrong command line or environment. Exported so the
 * end-to-end tests run it in the same process, on the test database.
 */
export async function run(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  io: RunIo = consoleIo,
): Promise<number> {
  let options;
  try {
    options = parseArgs(argv, env, io.now);
  } catch (error) {
    if (!(error instanceof SeedArgsError)) throw error;
    io.error(`${error.message}\n\n${USAGE}`);
    return 2;
  }
  const databaseUrl = env.DATABASE_URL;
  if (databaseUrl === undefined || databaseUrl === '') {
    io.error(`DATABASE_URL: is not set\n\n${USAGE}`);
    return 2;
  }

  const data = buildProfile(options);
  assertValid(data);

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: databaseUrl }),
  });
  try {
    const summary = await writeSeed(prisma, data);
    io.log(
      `Seeded "${options.profile}" (seed ${String(options.seed)}, ${String(options.months)} months, today ${toIsoDate(options.today)}) ` +
        `for user ${options.userId}:`,
    );
    for (const [table, count] of Object.entries(summary)) {
      if (count > 0) io.log(`  ${table}: ${String(count)}`);
    }
    return 0;
  } catch (error) {
    if (
      error instanceof SeedDatabaseNotEmptyError ||
      error instanceof SeedSchemaMissingError
    ) {
      io.error(error.message);
      return 1;
    }
    // Anything else (the database is down, a row is refused) happened inside
    // the one transaction, so nothing was written
    io.error(
      `The seed failed and wrote nothing: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  } finally {
    await prisma.$disconnect();
  }
}

// Run from the command line (`node dist/seed/main.js demo`), not when a test imports `run`
if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = await run(process.argv.slice(2), process.env);
}
