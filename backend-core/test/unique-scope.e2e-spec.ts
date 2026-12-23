import { Server } from 'http';
import { INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { RequestContext } from '../src/request-context/request-context.js';
import { createApp } from './create-app.js';
import {
  createAccount,
  createTestPrisma,
  createUser,
  resetDatabase,
  violatedConstraint,
} from './support/database.js';
import { OwnedDelegate, ROWS } from './support/rows.js';
import { TestAppModule } from './support/test-app.module.js';
import { MISSING_ID } from './support/ids.js';

type Data = Record<string, unknown>;
type Build = (db: PrismaClient, userId: string) => Promise<Data> | Data;

/**
 * A unique constraint that was scoped by a parent and now starts with `userId`
 * (#158). `fields` is what the 409 `DB_CONFLICT` names; the row comes from
 * `ROWS` (test/support/rows.ts), with `extra` for what its builder leaves
 * unset and `build` for a variant of it. `second` changes a duplicate so that
 * it breaks this constraint only.
 */
interface ScopedUnique {
  model: OwnedDelegate;
  fields: string;
  extra?: Data;
  build?: Build;
  second?: (data: Data) => Data;
}

const SCOPED_UNIQUES: ScopedUnique[] = [
  {
    model: 'transaction',
    fields: 'userId, accountId, bankId',
    extra: { bankId: 'TX-1' },
  },
  {
    model: 'transaction',
    fields: 'userId, accountId, importHash',
    extra: { importHash: 'hash-1' },
  },
  { model: 'category', fields: 'userId, groupId, nameKey' },
  {
    model: 'importTemplateCategoryMapping',
    fields: 'userId, templateId, bankCategory',
  },
  { model: 'ruleConditionReference', fields: 'userId, conditionId, payeeId' },
  {
    model: 'ruleConditionReference',
    fields: 'userId, conditionId, accountId',
    build: async (db, userId) => {
      const { id: ruleId } = await db.rule.create({
        data: { userId, position: 1, conditionsOp: 'ALL' },
      });
      const { id: conditionId } = await db.ruleCondition.create({
        data: { userId, ruleId, field: 'ACCOUNT', operator: 'ONE_OF' },
      });
      return {
        userId,
        conditionId,
        accountId: await createAccount(db, userId, 'Checking'),
      };
    },
  },
  { model: 'ruleAction', fields: 'userId, ruleId, type' },
  { model: 'monthlyBudget', fields: 'userId, categoryId, month' },
  {
    model: 'savingsGoal',
    fields: 'userId, activeAccountId',
    // The same account with another name: only the account's unique breaks.
    second: (data) => ({
      ...data,
      name: 'Other',
      nameKey: 'other',
      activeNameKey: 'other',
    }),
  },
];

interface CreateDelegate {
  create(args: { data: Data }): Promise<{ id: string }>;
}

const delegateOf = (client: unknown, model: OwnedDelegate) =>
  (client as Record<OwnedDelegate, CreateDelegate>)[model];

const FIXED_USER_ID = process.env.FIXED_USER_ID ?? '';

// A unique constraint is checked while the row is written and a foreign key at
// the end of the statement, so a write that references another user's parent
// hit a unique constraint scoped by that parent first when the other user had
// a row there: 409 DB_CONFLICT instead of 409 DB_FOREIGN_KEY, which told that
// the row exists. With userId in every constraint a row of one user never
// collides with a row of another, and the foreign key answers (D-130, DM-7).
describe('Unique constraints scoped by a parent (E2E, database)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let cls: ClsService<RequestContext>;
  let db: PrismaClient;
  let userB: string;

  const post = (model: OwnedDelegate, data: Data) =>
    request(app.getHttpServer() as Server)
      .post(`/api/v1/test/rows/${model}`)
      .send(data);

  /** The row of the constraint's model for `userId`, with its own parents. */
  const rowOf = async (c: ScopedUnique, userId: string): Promise<Data> => ({
    ...(await (c.build ?? ROWS[c.model])(db, userId)),
    ...c.extra,
  });

  /** What the application answers: the status and body, without the clock. */
  const answer = (res: request.Response) => {
    const { timestamp: _, ...body } = res.body as Data;
    return { status: res.status, body };
  };

  beforeAll(async () => {
    db = createTestPrisma();
    const moduleRef = await Test.createTestingModule({
      imports: [TestAppModule],
    }).compile();
    app = await createApp(moduleRef);
    prisma = app.get(PrismaService);
    cls = app.get(ClsService);
  });

  beforeEach(async () => {
    await resetDatabase(db);
    // The user of every request is the fixed user (D-48).
    await db.user.create({ data: { id: FIXED_USER_ID } });
    userB = await createUser(db);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await resetDatabase(db);
    await db.$disconnect();
    await app.close();
  });

  // The primary key is the one unique index without userId (D-138): a write
  // that sets an id is refused before the database, so the answer is the same
  // for the id of a row of another user and for a free one. A refusal is a
  // module that sent an id, a bug: the answer is a generic 500.
  describe.each(Object.keys(ROWS) as OwnedDelegate[])('%s id', (model) => {
    it('answers the same for the id of another user row and for a free id', async () => {
      // The filter logs each refusal as an error: expected here.
      vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const othersRow = await delegateOf(db, model).create({
        data: await ROWS[model](db, userB),
      });
      const own = await ROWS[model](db, FIXED_USER_ID);

      const taken = answer(await post(model, { ...own, id: othersRow.id }));
      const free = answer(
        await post(model, {
          ...own,
          id: MISSING_ID,
        }),
      );

      expect(taken.status).toBe(500);
      expect(free).toEqual(taken);
    });
  });

  describe.each(SCOPED_UNIQUES)('$model ($fields)', (c) => {
    it('DM-7: a write that references the parent of another user answers the same with or without a colliding row', async () => {
      // B's parents exist; the write of the fixed user carries their ids and
      // the other values of the constraint.
      const others = await rowOf(c, userB);
      const asUser = <T>(fn: () => Promise<T>) =>
        cls.runWith({ userId: FIXED_USER_ID }, async () => await fn());

      const withoutRow = {
        http: answer(await post(c.model, others)),
        data: await asUser(() =>
          violatedConstraint(
            delegateOf(prisma, c.model).create({ data: others }),
          ),
        ),
      };
      await delegateOf(db, c.model).create({ data: others });
      const withRow = {
        http: answer(await post(c.model, others)),
        data: await asUser(() =>
          violatedConstraint(
            delegateOf(prisma, c.model).create({ data: others }),
          ),
        ),
      };

      expect(withoutRow.http).toMatchObject({
        status: 409,
        body: { statusCode: 409, error: 'DB_FOREIGN_KEY' },
      });
      expect(withRow.http).toEqual(withoutRow.http);
      expect(withoutRow.data).toMatchObject({ code: 'P2003' });
      expect(withRow.data).toEqual(withoutRow.data);
    });

    it('a duplicate of the same user is still a 409 DB_CONFLICT with the fields', async () => {
      const own = await rowOf(c, FIXED_USER_ID);

      expect((await post(c.model, own)).status).toBe(201);
      const duplicate = answer(await post(c.model, c.second?.(own) ?? own));

      expect(duplicate).toMatchObject({
        status: 409,
        body: {
          statusCode: 409,
          error: 'DB_CONFLICT',
          message: `Duplicate entry for field: ${c.fields}`,
        },
      });
    });
  });
});
