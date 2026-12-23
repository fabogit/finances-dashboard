import { PrismaClient } from '@prisma/client';
import { parseArgs } from '../src/seed/args.js';
import { FIXTURE_TODAY, SEED_PROFILES } from '../src/seed/constants.js';
import type { SeedData } from '../src/seed/data.js';
import { run, type RunIo } from '../src/seed/main.js';
import { buildProfile } from '../src/seed/profiles/index.js';
import { writeSeed, SeedSchemaMissingError } from '../src/seed/write.js';
import { createTestPrisma, resetDatabase } from './support/database.js';

const FIXED_USER_ID = '3f2b8c1a-6d4e-4b7a-9c05-1e8f7a2d5b90';
const ARGS = ['--today', FIXTURE_TODAY, '--seed', '1'];

/** `run` with its own output captured, and the environment of the tests. */
async function seed(
  args: string[],
  env: Record<string, string | undefined> = {},
) {
  const lines: string[] = [];
  const errors: string[] = [];
  const io: RunIo = {
    log: (line) => lines.push(line),
    error: (line) => errors.push(line),
  };
  const code = await run(
    args,
    { DATABASE_URL: process.env.DATABASE_URL, FIXED_USER_ID, ...env },
    io,
  );
  return { code, lines, errors };
}

/** Every table, each ordered by id, as the database holds it. */
async function dump(prisma: PrismaClient): Promise<SeedData> {
  const orderBy = { id: 'asc' } as const;
  return {
    users: await prisma.user.findMany({ orderBy }),
    categoryGroups: await prisma.categoryGroup.findMany({ orderBy }),
    categories: await prisma.category.findMany({ orderBy }),
    payees: await prisma.payee.findMany({ orderBy }),
    importTemplates: await prisma.importTemplate.findMany({ orderBy }),
    importTemplateMappings: await prisma.importTemplateCategoryMapping.findMany(
      { orderBy },
    ),
    accounts: await prisma.account.findMany({ orderBy }),
    transactions: await prisma.transaction.findMany({ orderBy }),
    rules: await prisma.rule.findMany({ orderBy }),
    ruleConditions: await prisma.ruleCondition.findMany({ orderBy }),
    ruleConditionReferences: await prisma.ruleConditionReference.findMany({
      orderBy,
    }),
    ruleActions: await prisma.ruleAction.findMany({ orderBy }),
    monthlyBudgets: await prisma.monthlyBudget.findMany({ orderBy }),
    savingsGoals: await prisma.savingsGoal.findMany({ orderBy }),
  } as SeedData;
}

/** The rows a profile builds, ordered by id like the dump. */
function ordered(data: SeedData): SeedData {
  const sorted = {} as Record<string, unknown[]>;
  for (const [table, rows] of Object.entries(data)) {
    sorted[table] = [...(rows as { id: string }[])].sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    );
  }
  return sorted as unknown as SeedData;
}

// Each reference of the schema, as table.column -> target: the seed's rows must
// stay on their owner's rows, read back from the database (D-111, DM-6).
const REFERENCES: [string, string, string][] = [
  ['Account', 'defaultImportTemplateId', 'ImportTemplate'],
  ['Category', 'groupId', 'CategoryGroup'],
  ['ImportTemplateCategoryMapping', 'categoryId', 'Category'],
  ['ImportTemplateCategoryMapping', 'templateId', 'ImportTemplate'],
  ['MonthlyBudget', 'categoryId', 'Category'],
  ['Payee', 'defaultCategoryId', 'Category'],
  ['RuleAction', 'accountId', 'Account'],
  ['RuleAction', 'categoryId', 'Category'],
  ['RuleAction', 'payeeId', 'Payee'],
  ['RuleAction', 'ruleId', 'Rule'],
  ['RuleCondition', 'ruleId', 'Rule'],
  ['RuleConditionReference', 'accountId', 'Account'],
  ['RuleConditionReference', 'conditionId', 'RuleCondition'],
  ['RuleConditionReference', 'payeeId', 'Payee'],
  ['SavingsGoal', 'accountId', 'Account'],
  ['SavingsGoal', 'activeAccountId', 'Account'],
  ['Transaction', 'accountId', 'Account'],
  ['Transaction', 'categoryId', 'Category'],
  ['Transaction', 'payeeId', 'Payee'],
  ['Transaction', 'transferId', 'Transaction'],
];

describe('Seed generator (E2E, database)', () => {
  let prisma: PrismaClient;

  beforeAll(() => {
    prisma = createTestPrisma();
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  describe.each(SEED_PROFILES)('profile %s', (profile) => {
    it('writes exactly the rows it builds, and the same rows again after a reset (D-132)', async () => {
      const options = parseArgs([profile, ...ARGS], {
        FIXED_USER_ID,
      });
      const first = await seed([profile, ...ARGS]);
      expect(first.errors).toEqual([]);
      expect(first.code).toBe(0);
      expect(first.lines[0]).toContain(`Seeded "${profile}"`);

      const written = await dump(prisma);
      expect(written).toEqual(ordered(buildProfile(options)));

      await resetDatabase(prisma);
      expect((await seed([profile, ...ARGS])).code).toBe(0);
      expect(await dump(prisma)).toEqual(written);
    });
  });

  it('keeps every reference of the edge profile on the rows of its own user (D-111)', async () => {
    expect((await seed(['edge', ...ARGS])).code).toBe(0);
    expect(await prisma.user.count()).toBe(2);
    for (const [table, column, target] of REFERENCES) {
      const [row] = await prisma.$queryRawUnsafe<{ leaks: bigint }[]>(
        `SELECT count(*) AS leaks FROM "${table}" t JOIN "${target}" x ON x."id" = t."${column}" WHERE x."userId" <> t."userId"`,
      );
      expect(row?.leaks, `${table}.${column}`).toBe(0n);
    }
  });

  it('gives each user of edge their own rows', async () => {
    await seed(['edge', ...ARGS]);
    const users = await prisma.user.findMany({ orderBy: { id: 'asc' } });
    expect(users.map((u) => u.timeZone).sort()).toEqual([
      'America/New_York',
      'Europe/Rome',
    ]);
    for (const user of users) {
      expect(
        await prisma.account.count({ where: { userId: user.id } }),
      ).toBeGreaterThan(0);
    }
  });

  it(
    'writes sixty months of demo within the transaction',
    { timeout: 60_000 },
    async () => {
      const result = await seed(['demo', '--months', '60', ...ARGS]);
      expect(result.errors).toEqual([]);
      expect(result.code).toBe(0);
      expect(await prisma.transaction.count()).toBeGreaterThan(1_500);
    },
  );

  it('refuses a database that already has a user, and changes nothing (D-131)', async () => {
    expect((await seed(['minimal', ...ARGS])).code).toBe(0);
    const before = await dump(prisma);
    const again = await seed(['demo', ...ARGS]);
    expect(again.code).toBe(1);
    expect(again.errors.join('\n')).toContain('pnpm run prisma:reset');
    expect(await dump(prisma)).toEqual(before);
  });

  it('writes nothing when the write fails half way', async () => {
    const data = buildProfile(parseArgs(['demo', ...ARGS], { FIXED_USER_ID }));
    // the last table written: a goal on an account that is not there
    data.savingsGoals[0].accountId = '00000000-0000-4000-8000-000000000000';
    data.savingsGoals[0].activeAccountId =
      '00000000-0000-4000-8000-000000000000';
    await expect(writeSeed(prisma, data)).rejects.toThrow();
    expect(await prisma.user.count()).toBe(0);
    expect(await prisma.transaction.count()).toBe(0);
  });

  it('says that the schema is missing when there are no tables', async () => {
    const empty = process.env.DATABASE_URL!.replace(
      '/finance_test_db',
      '/postgres',
    );
    expect(empty).not.toBe(process.env.DATABASE_URL);
    const result = await seed(['empty', ...ARGS], { DATABASE_URL: empty });
    expect(result.code).toBe(1);
    expect(result.errors.join('\n')).toContain('pnpm run prisma:push');
    // the same through the writer, on a schema that does not exist
    const { PrismaPg } = await import('@prisma/adapter-pg');
    const stray = new PrismaClient({
      adapter: new PrismaPg(
        { connectionString: process.env.DATABASE_URL },
        { schema: 'seed_no_such_schema' },
      ),
    });
    try {
      await expect(
        writeSeed(
          stray,
          buildProfile(parseArgs(['empty', ...ARGS], { FIXED_USER_ID })),
        ),
      ).rejects.toBeInstanceOf(SeedSchemaMissingError);
    } finally {
      await stray.$disconnect();
    }
  });

  it('fails with a message, and writes nothing, when the database is down', async () => {
    const result = await seed(['empty', ...ARGS], {
      DATABASE_URL: 'postgresql://nobody:nothing@127.0.0.1:1/none',
    });
    expect(result.code).toBe(1);
    expect(result.errors.join('\n')).toContain('wrote nothing');
  });

  it('exits with 2 and writes nothing on a wrong command line or environment', async () => {
    const badProfile = await seed(['nope']);
    expect(badProfile.code).toBe(2);
    expect(badProfile.errors.join('\n')).toContain('Usage: seed');
    const noUser = await seed(['demo'], { FIXED_USER_ID: undefined });
    expect(noUser.code).toBe(2);
    expect(noUser.errors.join('\n')).toContain('FIXED_USER_ID');
    const noDatabase = await seed(['demo'], { DATABASE_URL: undefined });
    expect(noDatabase.code).toBe(2);
    expect(await prisma.user.count()).toBe(0);
  });
});
