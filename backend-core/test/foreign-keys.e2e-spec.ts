import { Server } from 'http';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { RequestContext } from '../src/request-context/request-context.js';
import { createApp } from './create-app.js';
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
  violatedConstraint,
} from './support/database.js';
import { REFERENCES } from './support/references.js';
import { OwnedDelegate, ROWS } from './support/rows.js';
import { TestAppModule } from './support/test-app.module.js';

interface ForeignKey {
  table: string;
  columns: string[];
  target: string;
  targetColumns: string[];
  onDelete: string;
  onUpdate: string;
}

const ON_DELETE: Record<string, string> = {
  a: 'NO ACTION',
  r: 'RESTRICT',
  c: 'CASCADE',
  n: 'SET NULL',
  d: 'SET DEFAULT',
};

// References between models carry the owner (D-111, data-model invariant 18).
// Each reference is also written through PrismaService with another user's id
// (#108): the API side of DM-6.
describe('Foreign keys (E2E, database)', () => {
  let prisma: PrismaClient;

  beforeAll(() => {
    prisma = createTestPrisma();
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.$disconnect();
  });

  const foreignKeys = () => prisma.$queryRaw<ForeignKey[]>`
    SELECT c.conrelid::regclass::text AS "table",
           c.confrelid::regclass::text AS "target",
           ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, i)
                 JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
                 ORDER BY k.i) AS "columns",
           ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY AS k(attnum, i)
                 JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum
                 ORDER BY k.i) AS "targetColumns",
           c.confdeltype::text AS "onDelete",
           c.confupdtype::text AS "onUpdate"
    FROM pg_constraint c
    WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace`;

  it('DM-6: a reference never points to another user row', async () => {
    const userA = await createUser(prisma);
    const userB = await createUser(prisma);
    const groceries = await createCategory(
      prisma,
      userB,
      await createGroup(prisma, userB, 'Food'),
      'Groceries',
    );
    const checking = await createAccount(prisma, userA, 'Checking');
    const ownGroceries = await createCategory(
      prisma,
      userA,
      await createGroup(prisma, userA, 'Food'),
      'Groceries',
    );
    const insertWithCategory = (categoryId: string) => prisma.$executeRaw`
      INSERT INTO "Transaction" ("userId", "accountId", "kind", "date", "amount", "categoryId")
      VALUES (${userA}::uuid, ${checking}::uuid, 'REGULAR', DATE '2026-11-01', -500,
              ${categoryId}::uuid)`;

    // The same write with A's own category is accepted: only the owner differs.
    await expect(insertWithCategory(ownGroceries)).resolves.toBe(1);

    const crossUser = prisma.$executeRaw`
      INSERT INTO "Transaction" ("userId", "accountId", "kind", "date", "amount", "categoryId")
      VALUES (${userA}::uuid, ${checking}::uuid, 'REGULAR', DATE '2026-11-01', -500,
              ${groceries}::uuid)`;
    expect(await sqlStateOf(crossUser)).toBe('23503');

    await expect(
      prisma.category.delete({ where: { id: groceries } }),
    ).resolves.toBeDefined();
  });

  it('every table has a userId foreign key to User (D-18, D-58)', async () => {
    const tables = await prisma.$queryRaw<{ table: string }[]>`
      SELECT format('%I', tablename) AS "table" FROM pg_tables
      WHERE schemaname = 'public' AND tablename <> 'User'`;
    const owned = (await foreignKeys())
      .filter((fk) => fk.target === '"User"')
      .map((fk) => {
        expect(fk).toMatchObject({
          columns: ['userId'],
          targetColumns: ['id'],
        });
        return fk.table;
      });

    expect(tables.length).toBeGreaterThan(0);
    expect(owned.sort()).toEqual(tables.map((t) => t.table).sort());
  });

  it('every reference between models is composite, (userId, xId) -> X(userId, id) (D-111)', async () => {
    const references = (await foreignKeys()).filter(
      (fk) => fk.target !== '"User"',
    );

    expect(references.length).toBeGreaterThan(0);
    for (const fk of references) {
      expect(fk, `${fk.table}(${fk.columns.join(', ')})`).toMatchObject({
        columns: ['userId', expect.any(String)],
        targetColumns: ['userId', 'id'],
      });
    }
  });

  it('every reference has the deletion behaviour of the data model', async () => {
    const all = await foreignKeys();
    const unquote = (name: string) => name.replaceAll('"', '');
    const described = all
      .filter((fk) => fk.target !== '"User"')
      .map(
        (fk) =>
          `${unquote(fk.table)}.${fk.columns[1]} -> ${unquote(fk.target)} ${ON_DELETE[fk.onDelete]}`,
      );

    expect(described.sort()).toEqual(REFERENCES);
    for (const fk of all.filter((fk) => fk.target === '"User"')) {
      expect(ON_DELETE[fk.onDelete], fk.table).toBe('CASCADE');
    }
  });

  it('deleting a user deletes every row of theirs (D-127)', async () => {
    const userId = await createUser(prisma);
    const otherUserId = await createUser(prisma);
    const othersAccount = await createAccount(prisma, otherUserId, 'Checking');
    const checking = await createAccount(prisma, userId, 'Checking');
    const savings = await createAccount(prisma, userId, 'Savings');
    const templateId = await createTemplate(prisma, userId, 'Fineco');
    await prisma.account.update({
      where: { id: checking },
      data: { defaultImportTemplateId: templateId },
    });
    const categoryId = await createCategory(
      prisma,
      userId,
      await createGroup(prisma, userId, 'Food'),
      'Groceries',
    );
    const payeeId = await createPayee(prisma, userId, 'Esselunga');
    await prisma.payee.update({
      where: { id: payeeId },
      data: { defaultCategoryId: categoryId },
    });
    const date = new Date('2026-11-01');
    await prisma.transaction.create({
      data: {
        userId,
        accountId: checking,
        kind: 'REGULAR',
        date,
        amount: -4500,
        categoryId,
        payeeId,
      },
    });
    const out = await prisma.transaction.create({
      data: {
        userId,
        accountId: checking,
        kind: 'TRANSFER',
        date,
        amount: -100,
      },
    });
    const into = await prisma.transaction.create({
      data: {
        userId,
        accountId: savings,
        kind: 'TRANSFER',
        date,
        amount: 100,
        transferId: out.id,
      },
    });
    await prisma.transaction.update({
      where: { id: out.id },
      data: { transferId: into.id },
    });
    const rule = await prisma.rule.create({
      data: { userId, position: 1, conditionsOp: 'ALL' },
    });
    const condition = await prisma.ruleCondition.create({
      data: { userId, ruleId: rule.id, field: 'PAYEE', operator: 'IS' },
    });
    await prisma.ruleConditionReference.create({
      data: { userId, conditionId: condition.id, payeeId },
    });
    await prisma.ruleAction.create({
      data: { userId, ruleId: rule.id, type: 'SET_CATEGORY', categoryId },
    });
    await prisma.importTemplateCategoryMapping.create({
      data: { userId, templateId, bankCategory: 'Spesa', categoryId },
    });
    await prisma.monthlyBudget.create({
      data: {
        userId,
        categoryId,
        month: new Date('2026-11-01'),
        amount: 30000,
      },
    });
    await prisma.savingsGoal.create({
      data: {
        userId,
        accountId: savings,
        name: 'Holiday',
        nameKey: 'holiday',
        targetAmount: 100000,
        activeAccountId: savings,
        activeNameKey: 'holiday',
      },
    });

    await prisma.user.delete({ where: { id: userId } });

    const tables = await prisma.$queryRaw<{ table: string }[]>`
      SELECT format('%I', tablename) AS "table" FROM pg_tables
      WHERE schemaname = 'public' AND tablename <> 'User'`;
    // Table names come from pg_tables, already quoted by format(%I).
    for (const { table } of tables) {
      const [{ left }] = await prisma.$queryRawUnsafe<{ left: number }[]>(
        `SELECT COUNT(*)::int AS "left" FROM ${table} WHERE "userId" = $1::uuid`,
        userId,
      );
      expect(left, table).toBe(0);
    }
    await expect(
      prisma.account.findUnique({ where: { id: othersAccount } }),
    ).resolves.not.toBeNull();
  });

  // Ids and owners never change: a cascading update of userId would move a
  // row's dependants to another user without an error (D-127).
  it('no reference follows a change of the key it points to', async () => {
    const references = (await foreignKeys()).filter(
      (fk) => fk.target !== '"User"',
    );

    expect(references.length).toBeGreaterThan(0);
    for (const fk of references) {
      expect(
        ON_DELETE[fk.onUpdate],
        `${fk.table}(${fk.columns.join(', ')})`,
      ).toBe('RESTRICT');
    }
  });

  // A reference that must be cleared when its target is deleted cannot use
  // SetNull on a composite key, which would also set userId to null: the
  // foreign key restricts, and the flow clears the reference and deletes in one
  // database transaction (D-127). From PostgreSQL 18 on a delete that a
  // RESTRICT key refuses has SQLSTATE 23001 (restrict_violation), not 23503.
  describe('clearing a reference before deleting its target (D-127)', () => {
    it('an import template used as an account default', async () => {
      const userId = await createUser(prisma);
      const templateId = await createTemplate(prisma, userId, 'Fineco');
      const accountId = await createAccount(prisma, userId, 'Checking');
      await prisma.account.update({
        where: { id: accountId },
        data: { defaultImportTemplateId: templateId },
      });

      expect(
        await sqlStateOf(
          prisma.importTemplate.delete({ where: { id: templateId } }),
        ),
      ).toBe('23001');

      await prisma.$transaction([
        prisma.account.updateMany({
          where: { userId, defaultImportTemplateId: templateId },
          data: { defaultImportTemplateId: null },
        }),
        prisma.importTemplate.delete({ where: { id: templateId } }),
      ]);
      const account = await prisma.account.findUniqueOrThrow({
        where: { id: accountId },
      });
      expect(account).toMatchObject({ userId, defaultImportTemplateId: null });
    });

    it('a payee of a transaction', async () => {
      const userId = await createUser(prisma);
      const payeeId = await createPayee(prisma, userId, 'Esselunga');
      const accountId = await createAccount(prisma, userId, 'Checking');
      const { id } = await prisma.transaction.create({
        data: {
          userId,
          accountId,
          payeeId,
          kind: 'REGULAR',
          date: new Date('2026-11-01'),
          amount: -4500,
        },
      });

      expect(
        await sqlStateOf(prisma.payee.delete({ where: { id: payeeId } })),
      ).toBe('23001');

      await prisma.$transaction([
        prisma.transaction.updateMany({
          where: { userId, payeeId },
          data: { payeeId: null },
        }),
        prisma.payee.delete({ where: { id: payeeId } }),
      ]);
      const transaction = await prisma.transaction.findUniqueOrThrow({
        where: { id },
      });
      expect(transaction).toMatchObject({ userId, payeeId: null });
    });

    it('a transfer pair: one side cannot go alone, both go together', async () => {
      const userId = await createUser(prisma);
      const checking = await createAccount(prisma, userId, 'Checking');
      const savings = await createAccount(prisma, userId, 'Savings');
      const date = new Date('2026-11-01');
      const [out, into] = await prisma.$transaction(async (tx) => {
        const a = await tx.transaction.create({
          data: {
            userId,
            accountId: checking,
            kind: 'TRANSFER',
            date,
            amount: -20000,
          },
        });
        const b = await tx.transaction.create({
          data: {
            userId,
            accountId: savings,
            kind: 'TRANSFER',
            date,
            amount: 20000,
            transferId: a.id,
          },
        });
        await tx.transaction.update({
          where: { id: a.id },
          data: { transferId: b.id },
        });
        return [a.id, b.id];
      });

      expect(
        await sqlStateOf(prisma.transaction.delete({ where: { id: out } })),
      ).toBe('23001');

      const { count } = await prisma.transaction.deleteMany({
        where: { id: { in: [out, into] } },
      });
      expect(count).toBe(2);
    });
  });
});

/** `Account` → `account`: the delegate of a model on the client. */
const delegateName = (model: string) =>
  (model.charAt(0).toLowerCase() + model.slice(1)) as OwnedDelegate;

interface CreateDelegate {
  create(args: { data: unknown }): Promise<{ id: string }>;
}

const delegateOf = (client: unknown, model: string) =>
  (client as Record<OwnedDelegate, CreateDelegate>)[delegateName(model)];

// The extension scopes reads, not the ids a write carries: a row written by
// user A with the id of user B's row in a reference is rejected by the
// composite foreign key (D-111), one test per reference. DM-6, above, proves
// the same in raw SQL for Transaction.categoryId.
describe('A reference to another user row, through PrismaService (E2E, database)', () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  let cls: ClsService<RequestContext>;
  let db: PrismaClient;

  beforeAll(async () => {
    db = createTestPrisma();
    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    await moduleRef.init();
    prisma = moduleRef.get(PrismaService);
    cls = moduleRef.get(ClsService);
  });

  afterAll(async () => {
    await resetDatabase(db);
    await db.$disconnect();
    await moduleRef.close();
  });

  it.each(REFERENCES)('%s', async (reference) => {
    const [, table, column, target] =
      /^(\w+)\.(\w+) -> (\w+) /.exec(reference) ?? [];
    await resetDatabase(db);
    const userA = await createUser(db);
    const userB = await createUser(db);
    const othersTarget = await delegateOf(db, target).create({
      data: await ROWS[delegateName(target)](db, userB),
    });
    const ownTarget = await delegateOf(db, target).create({
      data: await ROWS[delegateName(target)](db, userA),
    });
    const ownRow = await ROWS[delegateName(table)](db, userA);

    const rejected = await cls.runWith({ userId: userA }, async () => {
      return await violatedConstraint(
        delegateOf(prisma, table).create({
          data: { ...ownRow, [column]: othersTarget.id },
        }),
      );
    });

    expect(rejected).toEqual({
      code: 'P2003',
      constraint: `${table}_userId_${column}_fkey`,
    });
    // The same write with A's own row is accepted: only the owner differs.
    await expect(
      cls.runWith({ userId: userA }, async () => {
        return await delegateOf(prisma, table).create({
          data: { ...ownRow, [column]: ownTarget.id },
        });
      }),
    ).resolves.toMatchObject({ [column]: ownTarget.id });
  });
});

const FIXED_USER_ID = process.env.FIXED_USER_ID ?? '';

// What an HTTP client gets when a RESTRICT key refuses a delete: the same
// 409 DB_FOREIGN_KEY with a generic message, through the Prisma Client (P2003)
// and through raw SQL (P2010), although PostgreSQL 18 and later report it
// with SQLSTATE 23001 instead of 23503 (D-137, #164).
describe('A delete refused by a RESTRICT key, over HTTP (E2E, database)', () => {
  let app: INestApplication;
  let db: PrismaClient;

  beforeAll(async () => {
    db = createTestPrisma();
    const moduleRef = await Test.createTestingModule({
      imports: [TestAppModule],
    }).compile();
    app = await createApp(moduleRef);
  });

  beforeEach(async () => {
    await resetDatabase(db);
    // The user of every request is the fixed user (D-48).
    await db.user.create({ data: { id: FIXED_USER_ID } });
  });

  afterAll(async () => {
    await resetDatabase(db);
    await db.$disconnect();
    await app.close();
  });

  it.each([
    ['the Prisma Client', 'rows'],
    ['raw SQL', 'raw/rows'],
  ])(
    'answers 409 DB_FOREIGN_KEY through %s, and the account stays',
    async (_, route) => {
      const accountId = await createAccount(db, FIXED_USER_ID, 'Holiday fund');
      await db.savingsGoal.create({
        data: {
          userId: FIXED_USER_ID,
          accountId,
          name: 'Japan',
          nameKey: 'japan',
          targetAmount: 500000,
          activeAccountId: accountId,
          activeNameKey: 'japan',
        },
      });

      const res = await request(app.getHttpServer() as Server).delete(
        `/api/v1/test/${route}/account/${accountId}`,
      );

      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({
        statusCode: 409,
        error: 'DB_FOREIGN_KEY',
      });
      expect((res.body as { message: string }).message).not.toMatch(
        /fkey|constraint|restrict|account|goal/i,
      );
      await expect(
        db.account.findUnique({ where: { id: accountId } }),
      ).resolves.not.toBeNull();
    },
  );
});
