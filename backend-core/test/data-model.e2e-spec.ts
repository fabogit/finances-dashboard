import { PrismaClient } from '@prisma/client';
import {
  createAccount,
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
    // with the UTC getters. The local ones give 31 October off UTC, which is
    // why the suites run in America/New_York.
    const read = await prisma.transaction.findUniqueOrThrow({ where: { id } });
    expect(read.date.toISOString().slice(0, 10)).toBe('2026-11-01');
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
});
