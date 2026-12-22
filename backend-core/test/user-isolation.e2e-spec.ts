import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Prisma, PrismaClient } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  MissingUserContextError,
  UnscopedOperationError,
} from '../src/prisma/user-scope.js';
import { RequestContext } from '../src/request-context/request-context.js';
import {
  createAccount,
  createCategory,
  createGroup,
  createPayee,
  createTestPrisma,
  createUser,
  resetDatabase,
} from './support/database.js';
import { OwnedDelegate, ROWS } from './support/rows.js';

/** A row as every model returns it: the fields the test reads. */
interface OwnedRow {
  id: string;
  userId: string;
}

/**
 * The delegate operations the test calls on any model. The models' own types
 * differ, so the test reaches them through this narrow view.
 */
interface ModelDelegate {
  create(args: { data: unknown }): Promise<OwnedRow>;
  createMany(args: {
    data: unknown[];
    skipDuplicates?: boolean;
  }): Promise<{ count: number }>;
  createManyAndReturn(args: {
    data: unknown[];
    skipDuplicates?: boolean;
  }): Promise<OwnedRow[]>;
  upsert(args: {
    where: { id: string };
    create: unknown;
    update: unknown;
  }): Promise<OwnedRow>;
  findUnique(args: { where: { id: string } }): Promise<OwnedRow | null>;
  findUniqueOrThrow(args: { where: { id: string } }): Promise<OwnedRow>;
  findFirst(args: { where: { id: string } }): Promise<OwnedRow | null>;
  findFirstOrThrow(args: { where: { id: string } }): Promise<OwnedRow>;
  findMany(args?: {
    where?: Record<string, unknown>;
    orderBy?: { id: 'asc' };
  }): Promise<OwnedRow[]>;
  count(): Promise<number>;
  aggregate(args: {
    _count: { _all: true };
  }): Promise<{ _count: { _all: number } }>;
  groupBy(args: {
    by: ['userId'];
    _count: { _all: true };
  }): Promise<{ userId: string; _count: { _all: number } }[]>;
  update(args: {
    where: { id: string };
    data: { updatedAt: Date };
  }): Promise<OwnedRow>;
  updateMany(args: {
    where?: { id: string };
    data: { updatedAt: Date };
  }): Promise<{ count: number }>;
  updateManyAndReturn(args: {
    where?: { id: string };
    data: { updatedAt: Date };
  }): Promise<OwnedRow[]>;
  delete(args: { where: { id: string } }): Promise<OwnedRow>;
  deleteMany(args: { where: { id: string } }): Promise<{ count: number }>;
}

const delegateOf = (client: unknown, model: OwnedDelegate) =>
  (client as Record<OwnedDelegate, ModelDelegate>)[model];

/** The Prisma error code of a rejected call. */
const prismaCode = async (promise: Promise<unknown>): Promise<string> => {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code;
  throw new Error(`Expected a Prisma error, got ${String(error)}`);
};

const MODELS = Object.keys(ROWS) as OwnedDelegate[];
const LATER = new Date('2030-01-01T00:00:00.000Z');

// Every query of the application goes through the extended PrismaService and
// reaches only the rows of the user in the request context (D-48, D-130).
// The models come from the schema, so a model added later is covered with no
// new test, only a builder in test/support/rows.ts.
describe('User isolation through PrismaService (E2E, database)', () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  let cls: ClsService<RequestContext>;
  let db: PrismaClient;
  let userA: string;
  let userB: string;

  /** Runs `fn` as `userId`, awaiting inside the context. */
  const as = <T>(userId: string, fn: () => Promise<T>): Promise<T> =>
    cls.runWith({ userId }, async () => await fn());

  beforeAll(async () => {
    db = createTestPrisma();
    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    await moduleRef.init();
    prisma = moduleRef.get(PrismaService);
    cls = moduleRef.get(ClsService);
  });

  beforeEach(async () => {
    await resetDatabase(db);
    userA = await createUser(db);
    userB = await createUser(db);
  });

  afterAll(async () => {
    await resetDatabase(db);
    await db.$disconnect();
    await moduleRef.close();
  });

  it('covers every model of the schema', () => {
    const owned = Object.values(Prisma.ModelName)
      .filter((model) => model !== 'User')
      .map((model) => model.charAt(0).toLowerCase() + model.slice(1));

    expect(MODELS.toSorted()).toEqual(owned.toSorted());
  });

  describe.each(MODELS)('%s', (model) => {
    let ownIds: string[];
    let othersIds: string[];
    let othersBefore: OwnedRow[];

    const createWithBase = async (userId: string) =>
      delegateOf(db, model).create({ data: await ROWS[model](db, userId) });

    beforeEach(async () => {
      ownIds = [
        (await createWithBase(userA)).id,
        (await createWithBase(userA)).id,
      ];
      othersIds = [
        (await createWithBase(userB)).id,
        (await createWithBase(userB)).id,
      ];
      othersBefore = await delegateOf(db, model).findMany({
        where: { userId: userB },
        orderBy: { id: 'asc' },
      });
    });

    // The rows of B, read without the extension, are exactly as they were.
    afterEach(async () => {
      await expect(
        delegateOf(db, model).findMany({
          where: { userId: userB },
          orderBy: { id: 'asc' },
        }),
      ).resolves.toEqual(othersBefore);
    });

    it('reads only the rows of the user', async () => {
      const scoped = delegateOf(prisma, model);
      const [othersId] = othersIds;

      await as(userA, async () => {
        await expect(
          scoped.findUnique({ where: { id: othersId } }),
        ).resolves.toBeNull();
        await expect(
          scoped.findUnique({ where: { id: ownIds[0] } }),
        ).resolves.toMatchObject({ id: ownIds[0], userId: userA });
        await expect(
          scoped.findFirst({ where: { id: othersId } }),
        ).resolves.toBeNull();
        expect(
          await prismaCode(
            scoped.findUniqueOrThrow({ where: { id: othersId } }),
          ),
        ).toBe('P2025');
        expect(
          await prismaCode(
            scoped.findFirstOrThrow({ where: { id: othersId } }),
          ),
        ).toBe('P2025');
        const many = await scoped.findMany();
        expect(many.map((row) => row.id).toSorted()).toEqual(ownIds.toSorted());
        await expect(scoped.count()).resolves.toBe(2);
        await expect(
          scoped.aggregate({ _count: { _all: true } }),
        ).resolves.toEqual({ _count: { _all: 2 } });
        await expect(
          scoped.groupBy({ by: ['userId'], _count: { _all: true } }),
        ).resolves.toEqual([{ userId: userA, _count: { _all: 2 } }]);
      });
    });

    it('updates only the rows of the user', async () => {
      const scoped = delegateOf(prisma, model);

      await as(userA, async () => {
        expect(
          await prismaCode(
            scoped.update({
              where: { id: othersIds[0] },
              data: { updatedAt: LATER },
            }),
          ),
        ).toBe('P2025');
        await expect(
          scoped.updateMany({
            where: { id: othersIds[0] },
            data: { updatedAt: LATER },
          }),
        ).resolves.toEqual({ count: 0 });
        await expect(
          scoped.updateManyAndReturn({
            where: { id: othersIds[0] },
            data: { updatedAt: LATER },
          }),
        ).resolves.toEqual([]);
        await expect(
          scoped.updateMany({ data: { updatedAt: LATER } }),
        ).resolves.toEqual({ count: 2 });
        const updated = await scoped.updateManyAndReturn({
          data: { updatedAt: LATER },
        });
        expect(updated.map((row) => row.id).toSorted()).toEqual(
          ownIds.toSorted(),
        );
      });
    });

    // The id names no row of the user, so the upsert creates one, with an id
    // of its own, and never takes the update branch on the other user's row.
    it('an upsert on another user row creates a row of the user', async () => {
      const scoped = delegateOf(prisma, model);
      const create = await ROWS[model](db, userA);

      await as(userA, async () => {
        const row = await scoped.upsert({
          where: { id: othersIds[0] },
          create,
          update: { updatedAt: LATER },
        });
        expect(row.userId).toBe(userA);
        expect([...ownIds, ...othersIds]).not.toContain(row.id);
        await expect(scoped.count()).resolves.toBe(3);
      });
    });

    it('deletes only the rows of the user', async () => {
      const scoped = delegateOf(prisma, model);

      await as(userA, async () => {
        expect(
          await prismaCode(scoped.delete({ where: { id: othersIds[0] } })),
        ).toBe('P2025');
        await expect(
          scoped.deleteMany({ where: { id: othersIds[0] } }),
        ).resolves.toEqual({ count: 0 });
        await expect(
          scoped.delete({ where: { id: ownIds[0] } }),
        ).resolves.toMatchObject({ id: ownIds[0] });
      });
    });

    it('creates rows for the user without being given userId', async () => {
      const scoped = delegateOf(prisma, model);
      const withoutUser = async () => {
        const { userId: _, ...data } = (await ROWS[model](db, userA)) as {
          userId: string;
        };
        return data;
      };
      const one = await withoutUser();
      const many = [await withoutUser(), await withoutUser()];

      await as(userA, async () => {
        await expect(scoped.create({ data: one })).resolves.toMatchObject({
          userId: userA,
        });
        await expect(scoped.createMany({ data: many })).resolves.toEqual({
          count: 2,
        });
        await expect(scoped.count()).resolves.toBe(5);
      });
    });

    // The primary key is the one unique index without userId, and a write that
    // sets the id of another user's row fails on it before any foreign key:
    // the extension refuses an id on every write, so the answer is the same
    // whether or not that row exists (D-138).
    it('refuses a write that sets an id, the same for the id of another user row and for a free one', async () => {
      const scoped = delegateOf(prisma, model);
      const attempts = async (id: string) => {
        const data = { ...(await ROWS[model](db, userA)), id };
        const calls = {
          create: () => scoped.create({ data }),
          createMany: () => scoped.createMany({ data: [data] }),
          'createMany, skipDuplicates': () =>
            scoped.createMany({ data: [data], skipDuplicates: true }),
          createManyAndReturn: () =>
            scoped.createManyAndReturn({ data: [data] }),
          upsert: () =>
            scoped.upsert({ where: { id }, create: data, update: {} }),
        };
        return as(userA, async () => {
          const answers: Record<string, string> = {};
          for (const [name, call] of Object.entries(calls)) {
            const error: unknown = await call().then(
              () => undefined,
              (e: unknown) => e,
            );
            expect(error, name).toBeInstanceOf(UnscopedOperationError);
            answers[name] = (error as Error).message;
          }
          return answers;
        });
      };

      const taken = await attempts(othersIds[0]);
      const free = await attempts('00000000-0000-4000-8000-0000000000ff');

      expect(taken).toEqual(free);
      await as(userA, async () => {
        await expect(delegateOf(prisma, model).count()).resolves.toBe(2);
      });
    });
  });

  // User has no userId: the user reaches only its own row (D-48).
  describe('User', () => {
    it('reads and updates only the user own row', async () => {
      await createAccount(db, userB, 'Checking');

      await as(userA, async () => {
        await expect(
          prisma.user.findUnique({ where: { id: userB } }),
        ).resolves.toBeNull();
        await expect(
          prisma.user.findFirst({ where: { AND: [{ id: userB }] } }),
        ).resolves.toBeNull();
        const users = await prisma.user.findMany({
          include: { accounts: true },
        });
        expect(users.map((user) => [user.id, user.accounts])).toEqual([
          [userA, []],
        ]);
        await expect(prisma.user.count()).resolves.toBe(1);
        expect(
          await prismaCode(
            prisma.user.update({
              where: { id: userB },
              data: { timeZone: 'UTC' },
            }),
          ),
        ).toBe('P2025');
        await expect(
          prisma.user.update({
            where: { id: userA },
            data: { timeZone: 'UTC' },
          }),
        ).resolves.toMatchObject({ id: userA, timeZone: 'UTC' });
      });
      await expect(
        db.user.findUniqueOrThrow({ where: { id: userB } }),
      ).resolves.toMatchObject({ timeZone: 'Europe/Rome' });
    });

    it('never creates or deletes a user', async () => {
      await as(userA, async () => {
        await expect(prisma.user.create({ data: {} })).rejects.toBeInstanceOf(
          UnscopedOperationError,
        );
        await expect(
          prisma.user.delete({ where: { id: userA } }),
        ).rejects.toBeInstanceOf(UnscopedOperationError);
        await expect(prisma.user.deleteMany()).rejects.toBeInstanceOf(
          UnscopedOperationError,
        );
      });
      await expect(db.user.count()).resolves.toBe(2);
    });
  });

  // A cursor is a unique where of its own: Prisma reads its row in a
  // subquery, and unscoped the answer tells whether another user's row exists.
  describe('a cursor', () => {
    const missing = '00000000-0000-4000-8000-0000000000ff';

    it('on another user row behaves as on a row that does not exist', async () => {
      // B's payee sorts before the two of A. The ids are given, since a count
      // takes a cursor only with an order on a unique field.
      const others = '00000000-0000-4000-8000-000000000001';
      const own = '00000000-0000-4000-8000-000000000002';
      const last = '00000000-0000-4000-8000-000000000003';
      await db.payee.createMany({
        data: [
          { id: others, userId: userB, name: 'Lidl', nameKey: 'lidl' },
          { id: own, userId: userA, name: 'Coop', nameKey: 'coop' },
          { id: last, userId: userA, name: 'Zeta', nameKey: 'zeta' },
        ],
      });
      // Asked of `count`, not of `findMany`: a `findMany` drops in memory the
      // rows before the cursor's own, which is not among the user's, so it
      // answers [] even unscoped. Unscoped, `count` finds B's row and answers
      // 2, the rows of A after it; 0 for an id that does not exist.
      const from = (id: string) =>
        prisma.payee.count({ cursor: { id }, orderBy: { id: 'asc' } });

      await as(userA, async () => {
        await expect(from(last)).resolves.toBe(1);
        await expect(from(missing)).resolves.toBe(0);
        await expect(from(others)).resolves.toBe(0);
      });
    });

    // User has no userId to scope the cursor with, and the user reaches one
    // row at most, so a cursor has no use there.
    it('is refused on User, the same for another user and for a missing id', async () => {
      const refusal = async (id: string) => {
        const error: unknown = await prisma.user
          .count({ cursor: { id }, orderBy: { id: 'asc' } })
          .then(
            (count) => count,
            (e: unknown) => e,
          );
        expect(error).toBeInstanceOf(UnscopedOperationError);
        return (error as Error).message;
      };

      await as(userA, async () => {
        expect(await refusal(userB)).toBe(await refusal(missing));
      });
    });
  });

  describe('a query with no user in the context (D-128)', () => {
    it('throws before reaching the database', async () => {
      await createPayee(db, userA, 'Coop');

      await expect(prisma.payee.findMany()).rejects.toBeInstanceOf(
        MissingUserContextError,
      );
      await expect(prisma.payee.deleteMany()).rejects.toBeInstanceOf(
        MissingUserContextError,
      );
      await expect(db.payee.count()).resolves.toBe(1);
    });

    // A PrismaPromise starts at its await: returned unawaited from the
    // callback, it runs after the context has closed.
    it('throws when the query is not awaited inside runWith', async () => {
      await expect(
        cls.runWith({ userId: userA }, () => prisma.payee.count()),
      ).rejects.toBeInstanceOf(MissingUserContextError);
    });
  });

  // A nested write on a composite relation writes the userId of the row it
  // connects: through an update it would move A's row to B with no error, and
  // the composite foreign keys do not catch it when the row has no other
  // composite reference. The extension refuses every relation field in the
  // data of a write, on both sides of the relation (D-130).
  describe('nested writes', () => {
    it('cannot move a row to another user through a nested connect', async () => {
      const payeeId = await createPayee(db, userA, 'Esselunga');
      const othersCategory = await createCategory(
        db,
        userB,
        await createGroup(db, userB, 'Food'),
        'Groceries',
      );

      await as(userA, async () => {
        await expect(
          prisma.payee.update({
            where: { id: payeeId },
            data: { defaultCategory: { connect: { id: othersCategory } } },
          }),
        ).rejects.toBeInstanceOf(UnscopedOperationError);
      });
      await expect(
        db.payee.findUniqueOrThrow({ where: { id: payeeId } }),
      ).resolves.toMatchObject({ userId: userA, defaultCategoryId: null });
    });

    // The unchecked input still takes nested writes on the side without the
    // foreign key: connecting B's rows to A's row would rewrite their userId.
    it('cannot take another user rows through a back-relation connect', async () => {
      const ownCategory = await createCategory(
        db,
        userA,
        await createGroup(db, userA, 'Food'),
        'Groceries',
      );
      const othersCategory = await createCategory(
        db,
        userB,
        await createGroup(db, userB, 'Food'),
        'Groceries',
      );
      const othersBudget = await db.monthlyBudget.create({
        data: {
          userId: userB,
          categoryId: othersCategory,
          month: new Date('2026-11-01'),
          amount: 30000,
        },
      });
      const othersTransaction = await db.transaction.create({
        data: {
          userId: userB,
          accountId: await createAccount(db, userB, 'Checking'),
          kind: 'REGULAR',
          date: new Date('2026-11-01'),
          amount: -100,
        },
      });

      await as(userA, async () => {
        await expect(
          prisma.category.update({
            where: { id: ownCategory },
            data: { monthlyBudgets: { connect: [{ id: othersBudget.id }] } },
          }),
        ).rejects.toBeInstanceOf(UnscopedOperationError);
        await expect(
          prisma.account.create({
            data: {
              name: 'Mine',
              nameKey: 'mine',
              type: 'CHECKING',
              isOnBudget: true,
              currency: 'EUR',
              transactions: { connect: [{ id: othersTransaction.id }] },
            } as never,
          }),
        ).rejects.toBeInstanceOf(UnscopedOperationError);
      });
      await expect(
        db.monthlyBudget.findUniqueOrThrow({ where: { id: othersBudget.id } }),
      ).resolves.toMatchObject({ userId: userB, categoryId: othersCategory });
      await expect(
        db.transaction.findUniqueOrThrow({
          where: { id: othersTransaction.id },
        }),
      ).resolves.toMatchObject({ userId: userB });
    });

    it('refuses a nested create', async () => {
      await as(userA, async () => {
        await expect(
          prisma.category.create({
            data: {
              name: 'Groceries',
              nameKey: 'groceries',
              group: {
                create: { name: 'Food', nameKey: 'food', isIncome: false },
              },
            } as never,
          }),
        ).rejects.toBeInstanceOf(UnscopedOperationError);
      });
      await expect(db.categoryGroup.count()).resolves.toBe(0);
    });
  });

  // A row not found and a foreign key violation are expected: the filter
  // answers them with a 4xx and logs a warning. The base client used to log
  // each of them as an empty "Prisma Error:" too.
  describe('the log', () => {
    it('writes no error for a rejection the filter answers with a 4xx', async () => {
      const othersPayee = await createPayee(db, userB, 'Coop');
      const othersAccount = await createAccount(db, userB, 'Checking');
      const logError = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      try {
        await as(userA, async () => {
          expect(
            await prismaCode(
              prisma.payee.update({
                where: { id: othersPayee },
                data: { name: 'Mine' },
              }),
            ),
          ).toBe('P2025');
          expect(
            await prismaCode(
              prisma.transaction.create({
                data: {
                  userId: userA,
                  accountId: othersAccount,
                  kind: 'REGULAR',
                  date: new Date('2026-11-01'),
                  amount: -4500,
                },
              }),
            ),
          ).toBe('P2003');
        });

        expect(logError).not.toHaveBeenCalled();
      } finally {
        logError.mockRestore();
      }
    });
  });
});
