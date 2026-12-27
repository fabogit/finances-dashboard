import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '@prisma/client';
import { toNameKey } from '../../src/common/name-key.js';

/**
 * A Prisma client on the test database, for the tests that exercise the
 * schema itself (data-model, foreign keys). Refuses any other database.
 */
export function createTestPrisma(): PrismaClient {
  const url = process.env.DATABASE_URL;
  if (!url?.includes('finance_test_db')) {
    throw new Error(`Refusing to run database tests on ${url}`);
  }
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
}

/** Removes every row: each table has a `userId` foreign key to `User`. */
export async function resetDatabase(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRaw`TRUNCATE TABLE "User" CASCADE`;
}

export async function createUser(prisma: PrismaClient): Promise<string> {
  const user = await prisma.user.create({ data: {} });
  return user.id;
}

export async function createAccount(
  prisma: PrismaClient,
  userId: string,
  name: string,
): Promise<string> {
  const account = await prisma.account.create({
    data: {
      userId,
      name,
      nameKey: toNameKey(name),
      type: 'CHECKING',
      isOnBudget: true,
      currency: 'EUR',
    },
  });
  return account.id;
}

export async function createGroup(
  prisma: PrismaClient,
  userId: string,
  name: string,
): Promise<string> {
  const group = await prisma.categoryGroup.create({
    data: { userId, name, nameKey: toNameKey(name), isIncome: false },
  });
  return group.id;
}

export async function createCategory(
  prisma: PrismaClient,
  userId: string,
  groupId: string,
  name: string,
): Promise<string> {
  const category = await prisma.category.create({
    data: { userId, groupId, name, nameKey: toNameKey(name) },
  });
  return category.id;
}

export async function createPayee(
  prisma: PrismaClient,
  userId: string,
  name: string,
): Promise<string> {
  const payee = await prisma.payee.create({
    data: { userId, name, nameKey: toNameKey(name) },
  });
  return payee.id;
}

export async function createTemplate(
  prisma: PrismaClient,
  userId: string,
  name: string,
): Promise<string> {
  const template = await prisma.importTemplate.create({
    data: {
      userId,
      name,
      nameKey: toNameKey(name),
      delimiter: ';',
      columns: {
        hasHeader: true,
        fields: { date: 'Data', description: 'Descrizione', amount: 'Importo' },
      },
      dateFormat: 'DD/MM/YYYY',
      decimalSeparator: ',',
      signConvention: 'SIGNED',
    },
  });
  return template.id;
}

/**
 * The PostgreSQL error code (SQLSTATE) behind a rejected Prisma call, raw SQL
 * included: `23505` unique, `23503` foreign key (a write whose reference has
 * no target), `23001` a delete refused by a `RESTRICT` foreign key (`23503`
 * before PostgreSQL 18), `23502` not null.
 */
export async function sqlStateOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      const cause = (
        error.meta?.driverAdapterError as { cause?: { originalCode?: string } }
      )?.cause;
      if (cause?.originalCode) return cause.originalCode;
    }
    throw error;
  }
  throw new Error('Expected the database to reject the write');
}

/** The constraint a rejected write violated, as the driver adapter reports it. */
export const violatedConstraint = async (promise: Promise<unknown>) => {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
    throw new Error(`Expected a Prisma error, got ${String(error)}`);
  }
  const cause = (
    error.meta?.driverAdapterError as {
      cause?: { constraint?: { index?: string } };
    }
  )?.cause;
  return { code: error.code, constraint: cause?.constraint?.index };
};
