import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import { RequestContext } from '../request-context/request-context.js';
import { scopePrisma } from './prisma.extension.js';
import {
  MissingUserContextError,
  UnscopedOperationError,
} from './user-scope.js';

// A client on a port where nothing listens: a query that reached the database
// would fail to connect, so an error of another kind was thrown before it.
const unreachable = () =>
  new PrismaClient({
    adapter: new PrismaPg({
      connectionString: 'postgresql://nobody:nothing@127.0.0.1:1/none',
    }),
  });

const contextWith = (userId?: string) =>
  ({ get: () => userId }) as unknown as ClsService<RequestContext>;

describe('scopePrisma', () => {
  it('should throw before the database when the context has no user (D-128)', async () => {
    const prisma = scopePrisma(unreachable(), contextWith(undefined));

    await expect(prisma.payee.findMany()).rejects.toBeInstanceOf(
      MissingUserContextError,
    );
    await expect(prisma.user.count()).rejects.toBeInstanceOf(
      MissingUserContextError,
    );
  });

  // Raw SQL filters on the user itself, but the rule holds for it too: with no
  // user, it throws before the database instead of binding `undefined`.
  it('should throw before the database on raw SQL when the context has no user (D-128)', async () => {
    const prisma = scopePrisma(unreachable(), contextWith(undefined));

    await expect(prisma.$queryRaw`SELECT 1`).rejects.toBeInstanceOf(
      MissingUserContextError,
    );
    await expect(prisma.$executeRaw`SELECT 1`).rejects.toBeInstanceOf(
      MissingUserContextError,
    );
  });

  it('should throw before the database on raw SQL in a transaction with no user (D-128)', async () => {
    const prisma = scopePrisma(unreachable(), contextWith(undefined));

    await expect(
      prisma.$transaction([prisma.$queryRaw`SELECT 1`]),
    ).rejects.toBeInstanceOf(MissingUserContextError);
  });

  it('should send the query to the database when the context has a user', async () => {
    const prisma = scopePrisma(
      unreachable(),
      contextWith('6f1c2d3e-4b5a-4c7d-8e9f-0a1b2c3d4e5f'),
    );

    const error = await prisma.payee.findMany().catch((e: unknown) => e);

    expect(error).not.toBeInstanceOf(MissingUserContextError);
    expect(error).toBeInstanceOf(Error);
  });

  // Raw SQL bypasses the extension. The template forms bind their values, and
  // every raw query filters on the user itself; the Unsafe forms take a string
  // that a value can end up concatenated into, so the application has none.
  it.each(['$queryRawUnsafe', '$executeRawUnsafe'] as const)(
    'should refuse %s before the database',
    async (method) => {
      const prisma = scopePrisma(
        unreachable(),
        contextWith('6f1c2d3e-4b5a-4c7d-8e9f-0a1b2c3d4e5f'),
      );

      await expect(prisma[method]('SELECT 1')).rejects.toBeInstanceOf(
        UnscopedOperationError,
      );
    },
  );

  it('should send a raw query written as a template to the database', async () => {
    const prisma = scopePrisma(
      unreachable(),
      contextWith('6f1c2d3e-4b5a-4c7d-8e9f-0a1b2c3d4e5f'),
    );

    for (const error of [
      await prisma.$queryRaw`SELECT 1`.catch((e: unknown) => e),
      await prisma.$executeRaw`SELECT 1`.catch((e: unknown) => e),
    ]) {
      expect(error).not.toBeInstanceOf(UnscopedOperationError);
      expect(error).not.toBeInstanceOf(MissingUserContextError);
      expect(error).toBeInstanceOf(Error);
    }
  });
});
