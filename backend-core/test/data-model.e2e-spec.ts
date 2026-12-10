import { PrismaClient } from '@prisma/client';
import { toNameKey } from '../src/common/name-key.js';
import {
  createAccount,
  createCategory,
  createGroup,
  createPayee,
  createTemplate,
  createTestPrisma,
  createUser,
  resetDatabase,
  sqlStateOf,
} from './support/database.js';

// The data-model examples at the database level (documents/domain/data-model.md
// § Examples). Their API side comes with the modules: DM-3 with #91.
describe('Data model (E2E, database)', () => {
  let prisma: PrismaClient;

  beforeAll(() => {
    prisma = createTestPrisma();
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.$disconnect();
  });

  it('DM-1: a calendar date has no time zone', async () => {
    const userId = await createUser(prisma);
    const accountId = await createAccount(prisma, userId, 'Checking');

    // A payment dated 01/11/2026 at 00:30: in UTC the same instant in Rome
    // falls on 31 October.
    const { id } = await prisma.transaction.create({
      data: {
        userId,
        accountId,
        kind: 'REGULAR',
        date: new Date('2026-11-01'),
        time: new Date('1970-01-01T00:30:00Z'),
        amount: -1250,
      },
    });

    const [stored] = await prisma.$queryRaw<
      { date: string; time: string; month: string }[]
    >`
      SELECT "date"::text AS date, "time"::text AS time, to_char("date", 'YYYY-MM') AS month
      FROM "Transaction" WHERE "id" = ${id}::uuid`;
    expect(stored).toEqual({
      date: '2026-11-01',
      time: '00:30:00',
      month: '2026-11',
    });

    // Read back, a DATE is a Date at midnight UTC: its calendar date is read
    // with the UTC getters. With the local ones this line reads 31 October in
    // America/New_York and passes in UTC, as the time zone of the suites
    // exists to catch in the modules (testing.md § Time zone).
    const read = await prisma.transaction.findUniqueOrThrow({ where: { id } });
    expect(read.date.toISOString().slice(0, 10)).toBe('2026-11-01');
  });

  it('DM-2: unique constraints are per user', async () => {
    const userA = await createUser(prisma);
    const userB = await createUser(prisma);
    await createGroup(prisma, userA, 'Home');

    await expect(createGroup(prisma, userB, 'Home')).resolves.toBeDefined();
    // "home " has the name key `home`, like A's "Home".
    expect(toNameKey('home ')).toBe('home');
    expect(await sqlStateOf(createGroup(prisma, userA, 'home '))).toBe('23505');
  });

  it('DM-2: account, payee and template names are unique per user, ignoring case (D-110)', async () => {
    const userA = await createUser(prisma);
    const userB = await createUser(prisma);
    for (const create of [createAccount, createPayee, createTemplate]) {
      await create(prisma, userA, 'Esselunga');
      await expect(create(prisma, userB, 'Esselunga')).resolves.toBeDefined();
      expect(await sqlStateOf(create(prisma, userA, ' ESSELUNGA'))).toBe(
        '23505',
      );
    }
  });

  it('DM-2: category names are unique per group, ignoring case (D-75, D-110)', async () => {
    const userId = await createUser(prisma);
    const home = await createGroup(prisma, userId, 'Home');
    const car = await createGroup(prisma, userId, 'Car');
    await createCategory(prisma, userId, home, 'Other');

    await expect(
      createCategory(prisma, userId, car, 'Other'),
    ).resolves.toBeDefined();
    expect(
      await sqlStateOf(createCategory(prisma, userId, home, 'other')),
    ).toBe('23505');
  });

  it('DM-3: amounts are exact integers in cents', async () => {
    const userId = await createUser(prisma);
    const accountId = await createAccount(prisma, userId, 'Checking');
    const date = new Date('2026-11-01');
    await prisma.transaction.createMany({
      data: [
        { userId, accountId, kind: 'STARTING_BALANCE', date, amount: 10 },
        { userId, accountId, kind: 'REGULAR', date, amount: 20 },
        { userId, accountId, kind: 'REGULAR', date, amount: -30 },
      ],
    });

    const [{ balance }] = await prisma.$queryRaw<{ balance: bigint }[]>`
      SELECT COALESCE(SUM("amount"), 0)::bigint AS balance
      FROM "Transaction" WHERE "accountId" = ${accountId}::uuid`;
    expect(Number(balance)).toBe(0);

    const { _sum } = await prisma.transaction.aggregate({
      where: { accountId },
      _sum: { amount: true },
    });
    expect(_sum.amount).toBe(0);

    const amounts = await prisma.transaction.findMany({
      where: { accountId },
      orderBy: { amount: 'desc' },
      select: { amount: true },
    });
    expect(amounts.map((t) => t.amount)).toEqual([20, 10, -30]);
  });

  it('DM-4: bank IDs are unique per account', async () => {
    const userId = await createUser(prisma);
    const otherUserId = await createUser(prisma);
    const checking = await createAccount(prisma, userId, 'Checking');
    const card = await createAccount(prisma, userId, 'Card');
    const othersChecking = await createAccount(prisma, otherUserId, 'Checking');
    const date = new Date('2026-11-01');
    const withBankId = (uid: string, accountId: string) =>
      prisma.transaction.create({
        data: {
          userId: uid,
          accountId,
          kind: 'REGULAR',
          date,
          amount: -500,
          bankId: 'TX-1',
        },
      });

    await withBankId(userId, checking);
    await expect(withBankId(userId, card)).resolves.toBeDefined();
    await expect(
      withBankId(otherUserId, othersChecking),
    ).resolves.toBeDefined();

    expect(await sqlStateOf(withBankId(userId, checking))).toBe('23505');
  });

  it('DM-5: a transaction always has an account', async () => {
    const userId = await createUser(prisma);
    await createAccount(prisma, userId, 'Checking');
    await createAccount(prisma, userId, 'Card');

    const withoutAccount = prisma.$executeRaw`
      INSERT INTO "Transaction" ("userId", "kind", "date", "amount")
      VALUES (${userId}::uuid, 'REGULAR', DATE '2026-11-01', -500)`;
    expect(await sqlStateOf(withoutAccount)).toBe('23502');
  });

  describe('column types and unique constraints', () => {
    const columns = () => prisma.$queryRaw<{ column: string; type: string }[]>`
      SELECT table_name || '.' || column_name AS "column", data_type AS "type"
      FROM information_schema.columns WHERE table_schema = 'public'`;

    it('DM-3: every amount is an integer number of cents, never a decimal or a float (D-59)', async () => {
      const all = await columns();
      const money = [
        'MonthlyBudget.amount',
        'RuleCondition.amount',
        'RuleCondition.amountTo',
        'SavingsGoal.targetAmount',
        'Transaction.amount',
      ];
      for (const column of money) {
        expect(all.find((c) => c.column === column)?.type, column).toBe(
          'integer',
        );
      }
      const inexact = all.filter((c) =>
        ['numeric', 'real', 'double precision', 'money'].includes(c.type),
      );
      expect(inexact).toEqual([]);
    });

    it('DM-1: dates are DATE, times TIME, audit columns timestamptz (D-30)', async () => {
      const all = await columns();
      const typeOf = (column: string) =>
        all.find((c) => c.column === column)?.type;
      for (const column of [
        'Transaction.date',
        'Account.closedAt',
        'MonthlyBudget.month',
        'RuleCondition.date',
        'SavingsGoal.targetDate',
      ]) {
        expect(typeOf(column), column).toBe('date');
      }
      expect(typeOf('Transaction.time')).toBe('time without time zone');
      const audit = all.filter((c) =>
        /\.(createdAt|updatedAt)$/.test(c.column),
      );
      expect(audit.length).toBeGreaterThan(0);
      for (const c of audit)
        expect(c.type, c.column).toBe('timestamp with time zone');
      expect(
        all.filter((c) => c.type === 'timestamp without time zone'),
      ).toEqual([]);
    });

    // A unique constraint scoped by a parent is checked before the foreign key,
    // so with another user's parent id it would answer P2002 instead of P2003
    // and tell that a row exists: every one starts with userId (#158, D-130).
    // The primary keys are not here: the extension refuses an id on a write,
    // not the schema (D-138, user-isolation.e2e-spec.ts).
    it('has userId first in every unique constraint (#158)', async () => {
      const uniques = await prisma.$queryRaw<{ unique: string }[]>`
        SELECT format('%s(%s)', t.relname,
               (SELECT string_agg(a.attname, ', ' ORDER BY k.i)
                FROM unnest(x.indkey) WITH ORDINALITY AS k(attnum, i)
                JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum)) AS "unique"
        FROM pg_index x
        JOIN pg_class t ON t.oid = x.indrelid
        WHERE x.indisunique AND NOT x.indisprimary
          AND t.relnamespace = 'public'::regnamespace`;

      expect(
        uniques.map((u) => u.unique).filter((u) => !u.includes('(userId, ')),
      ).toEqual([]);
    });

    // The unique constraints of data-model.md, model by model. A plain unique
    // over nullable columns already ignores rows with NULL, which gives the
    // "where not null" of the spec and the partial uniqueness of goals (D-110).
    it('has exactly the unique constraints of the data model', async () => {
      const uniques = await prisma.$queryRaw<{ unique: string }[]>`
        SELECT format('%s(%s)', t.relname,
               (SELECT string_agg(a.attname, ', ' ORDER BY k.i)
                FROM unnest(x.indkey) WITH ORDINALITY AS k(attnum, i)
                JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum)) AS "unique"
        FROM pg_index x
        JOIN pg_class t ON t.oid = x.indrelid
        WHERE x.indisunique AND NOT x.indisprimary
          AND t.relnamespace = 'public'::regnamespace`;

      expect(uniques.map((u) => u.unique).sort()).toEqual(
        [
          'Account(userId, id)',
          'Account(userId, nameKey)',
          'Category(userId, groupId, nameKey)',
          'Category(userId, id)',
          'Category(userId, systemKey)',
          'CategoryGroup(userId, id)',
          'CategoryGroup(userId, nameKey)',
          'ImportTemplate(userId, id)',
          'ImportTemplate(userId, nameKey)',
          'ImportTemplateCategoryMapping(userId, templateId, bankCategory)',
          'MonthlyBudget(userId, categoryId, month)',
          'Payee(userId, id)',
          'Payee(userId, nameKey)',
          'Rule(userId, id)',
          'Rule(userId, position)',
          'RuleAction(userId, ruleId, type)',
          'RuleCondition(userId, id)',
          'RuleConditionReference(userId, conditionId, accountId)',
          'RuleConditionReference(userId, conditionId, payeeId)',
          'SavingsGoal(userId, activeAccountId)',
          'SavingsGoal(userId, activeNameKey)',
          'Transaction(userId, accountId, bankId)',
          'Transaction(userId, accountId, importHash)',
          'Transaction(userId, id)',
          'Transaction(userId, transferId)',
        ].sort(),
      );
    });
  });

  describe('savings goals (D-106, D-107, D-110)', () => {
    const createGoal = (userId: string, accountId: string, name: string) =>
      prisma.savingsGoal.create({
        data: {
          userId,
          accountId,
          name,
          nameKey: toNameKey(name),
          targetAmount: 500000,
          activeAccountId: accountId,
          activeNameKey: toNameKey(name),
        },
      });

    it('rejects two goals that are not archived on one account, or with one name', async () => {
      const userId = await createUser(prisma);
      const holiday = await createAccount(prisma, userId, 'Holiday fund');
      const car = await createAccount(prisma, userId, 'Car fund');
      await createGoal(userId, holiday, 'Holiday');

      expect(await sqlStateOf(createGoal(userId, holiday, 'Japan'))).toBe(
        '23505',
      );
      expect(await sqlStateOf(createGoal(userId, car, 'holiday '))).toBe(
        '23505',
      );
    });

    it('accepts a new goal once the old one is archived', async () => {
      const userId = await createUser(prisma);
      const holiday = await createAccount(prisma, userId, 'Holiday fund');
      const old = await createGoal(userId, holiday, 'Holiday');
      await prisma.savingsGoal.update({
        where: { id: old.id },
        data: {
          status: 'ARCHIVED',
          activeAccountId: null,
          activeNameKey: null,
        },
      });

      await expect(
        createGoal(userId, holiday, 'Holiday'),
      ).resolves.toBeDefined();
    });

    it('rejects deleting an account that a goal uses (D-106)', async () => {
      const userId = await createUser(prisma);
      const holiday = await createAccount(prisma, userId, 'Holiday fund');
      await createGoal(userId, holiday, 'Holiday');

      expect(
        await sqlStateOf(prisma.account.delete({ where: { id: holiday } })),
      ).toBe('23503');
    });

    it('rejects deleting an account that an archived goal uses (D-106)', async () => {
      const userId = await createUser(prisma);
      const holiday = await createAccount(prisma, userId, 'Holiday fund');
      const goal = await createGoal(userId, holiday, 'Holiday');
      await prisma.savingsGoal.update({
        where: { id: goal.id },
        data: {
          status: 'ARCHIVED',
          activeAccountId: null,
          activeNameKey: null,
        },
      });

      expect(
        await sqlStateOf(prisma.account.delete({ where: { id: holiday } })),
      ).toBe('23503');
    });
  });
});
