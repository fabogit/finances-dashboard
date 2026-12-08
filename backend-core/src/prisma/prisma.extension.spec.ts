import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import { RequestContext } from '../request-context/request-context.js';
import { scopePrisma } from './prisma.extension.js';
import { MissingUserContextError } from './user-scope.js';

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

  it('should send the query to the database when the context has a user', async () => {
    const prisma = scopePrisma(
      unreachable(),
      contextWith('6f1c2d3e-4b5a-4c7d-8e9f-0a1b2c3d4e5f'),
    );

    const error = await prisma.payee.findMany().catch((e: unknown) => e);

    expect(error).not.toBeInstanceOf(MissingUserContextError);
    expect(error).toBeInstanceOf(Error);
  });
});
