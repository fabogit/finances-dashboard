import { Logger } from '@nestjs/common';
import request from 'supertest';
import {
  CategoryGroupMissingError,
  CategoryMissingError,
} from '../src/modules/categories/categories.errors.js';
import { CategoriesRepository } from '../src/modules/categories/categories.repository.js';
import {
  openAccount,
  referencesTo,
  writeBudgets,
  writePayees,
  writeRuleSettingCategory,
  writeTemplate,
  writeTransactions,
} from './support/categories.js';
import {
  createAccount,
  createCategory,
  createGroup,
  createUser,
} from './support/database.js';
import {
  asUser,
  createLedgerApp,
  FIXED_USER_ID,
  LedgerApp,
  resetWithFixedUser,
} from './support/ledger.js';
import { holdRowLock } from './support/locks.js';

const GROUPS = '/api/v1/category-groups';
const CATEGORIES = '/api/v1/categories';
const MISSING_ID = '00000000-0000-4000-8000-000000000000';

/** How long a raw lock may take to count as not waiting for another user's row. */
const NO_WAIT_MS = 1000;

// Requests run as the fixed user (D-48). Another user's group or category
// answers 404 on every route with an :id, never 403, and as a reference in a
// body it answers exactly like one that does not exist; nothing of the other
// user changes. Each raw query of the module reads only the rows of the user
// in the context (D-130).
describe('Categories isolation (E2E)', () => {
  let ledger: LedgerApp;
  let repository: CategoriesRepository;
  let other: string;
  let othersGroup: string;
  let othersRestaurants: string;

  /** Everything of the other user that a request could touch. */
  const othersRows = async () => ({
    groups: await ledger.db.categoryGroup.findMany({
      where: { userId: other },
      orderBy: { id: 'asc' },
    }),
    categories: await ledger.db.category.findMany({
      where: { userId: other },
      orderBy: { id: 'asc' },
    }),
    transactions: await ledger.db.transaction.findMany({
      where: { userId: other },
      select: { id: true, categoryId: true },
      orderBy: { id: 'asc' },
    }),
    references: await referencesTo(ledger.db, othersRestaurants),
  });

  const group = async (name: string): Promise<string> =>
    (
      (
        await request(ledger.server)
          .post(GROUPS)
          .send({ name, isIncome: false })
          .expect(201)
      ).body as { id: string }
    ).id;

  const category = async (groupId: string, name: string): Promise<string> =>
    (
      (
        await request(ledger.server)
          .post(CATEGORIES)
          .send({ groupId, name })
          .expect(201)
      ).body as { id: string }
    ).id;

  beforeAll(async () => {
    ledger = await createLedgerApp(new Date('2026-11-10T12:00:00.000Z'));
    repository = ledger.app.get(CategoriesRepository);
  });

  beforeEach(async () => {
    await resetWithFixedUser(ledger.db);
    // The other user's "Food › Restaurants", with what can point to it.
    other = await createUser(ledger.db);
    othersGroup = await createGroup(ledger.db, other, 'Food');
    othersRestaurants = await createCategory(
      ledger.db,
      other,
      othersGroup,
      'Restaurants',
    );
    const account = await createAccount(ledger.db, other, 'Checking');
    await writeTransactions(
      ledger,
      { accountId: account, categoryId: othersRestaurants, count: 5 },
      other,
    );
    await writeBudgets(ledger, othersRestaurants, ['2026-11-01'], 30000, other);
    await writePayees(
      ledger,
      { prefix: 'Trattoria', count: 2, defaultCategoryId: othersRestaurants },
      other,
    );
    await writeRuleSettingCategory(ledger, othersRestaurants, {}, other);
    await writeTemplate(
      ledger,
      'Fineco account',
      { Ristoranti: othersRestaurants },
      other,
    );
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await ledger.app.close();
    await ledger.db.$disconnect();
  });

  describe("every route with an :id answers 404 to another user's row", () => {
    it.each([
      ['PATCH /category-groups/:id', 'patch', GROUPS, '', { name: 'Mine' }],
      [
        'POST /category-groups/:id/deletion/preview',
        'post',
        GROUPS,
        '/deletion/preview',
        { targetCategoryId: null },
      ],
      [
        'POST /category-groups/:id/deletion',
        'post',
        GROUPS,
        '/deletion',
        { targetCategoryId: null },
      ],
    ] as const)('%s', async (_, method, base, suffix, body) => {
      const before = await othersRows();
      const server = request(ledger.server);
      const res = await server[method](`${base}/${othersGroup}${suffix}`)
        .send(body)
        .expect(404);
      expect(res.body).toMatchObject({
        error: 'CATEGORY_GROUP_NOT_FOUND',
        message: 'Category group not found',
      });
      expect(await othersRows()).toEqual(before);
    });

    it.each([
      ['PATCH /categories/:id', 'patch', '', { name: 'Mine' }],
      [
        'POST /categories/:id/deletion/preview',
        'post',
        '/deletion/preview',
        { targetCategoryId: null },
      ],
      [
        'POST /categories/:id/deletion',
        'post',
        '/deletion',
        { targetCategoryId: null },
      ],
    ] as const)('%s', async (_, method, suffix, body) => {
      const before = await othersRows();
      const server = request(ledger.server);
      const res = await server[method](
        `${CATEGORIES}/${othersRestaurants}${suffix}`,
      )
        .send(body)
        .expect(404);
      expect(res.body).toMatchObject({
        error: 'CATEGORY_NOT_FOUND',
        message: 'Category not found',
      });
      expect(await othersRows()).toEqual(before);
    });
  });

  describe("another user's row in a body answers like one that does not exist", () => {
    it('groupId of another user, to create or to move a category', async () => {
      const home = await group('Home');
      const rent = await category(home, 'Rent');
      const before = await othersRows();
      const answers: unknown[] = [];
      for (const groupId of [othersGroup, MISSING_ID]) {
        answers.push(
          (
            await request(ledger.server)
              .post(CATEGORIES)
              .send({ groupId, name: 'Dinner' })
              .expect(422)
          ).body,
          (
            await request(ledger.server)
              .patch(`${CATEGORIES}/${rent}`)
              .send({ groupId })
              .expect(422)
          ).body,
        );
      }
      for (const body of answers) {
        expect(body).toMatchObject({
          error: 'GROUP_NOT_FOUND',
          message: 'groupId: no category group of the user has this id',
        });
      }
      expect(await othersRows()).toEqual(before);
    });

    it('targetCategoryId of another user, to delete a category or a group', async () => {
      const home = await group('Home');
      const rent = await category(home, 'Rent');
      const spare = await group('Spare');
      const before = await othersRows();
      for (const target of [othersRestaurants, MISSING_ID]) {
        for (const path of [
          `${CATEGORIES}/${rent}/deletion/preview`,
          `${CATEGORIES}/${rent}/deletion`,
          `${GROUPS}/${spare}/deletion/preview`,
          `${GROUPS}/${spare}/deletion`,
        ]) {
          const res = await request(ledger.server)
            .post(path)
            .send({ targetCategoryId: target })
            .expect(422);
          expect(res.body).toMatchObject({
            error: 'DELETION_TARGET_NOT_FOUND',
            message: 'targetCategoryId: no category of the user has this id',
          });
        }
      }
      expect(await othersRows()).toEqual(before);
    });
  });

  it("reads only the user's groups and categories in the tree", async () => {
    const food = await group('Food');
    await category(food, 'Restaurants');
    const res = await request(ledger.server).get(GROUPS).expect(200);
    expect(res.body).toEqual([
      expect.objectContaining({
        id: food,
        categories: [expect.objectContaining({ name: 'Restaurants' })],
      }),
    ]);
  });

  it("creates a group with the name of another user's group (D-110)", async () => {
    await group('Food');
    expect(
      await ledger.db.categoryGroup.count({ where: { name: 'Food' } }),
    ).toBe(2);
  });

  describe('CAT-7 · Deletion is scoped to the user', () => {
    it('leaves the other user\'s "Restaurants" and its transactions unchanged', async () => {
      const food = await group('Food');
      const restaurants = await category(food, 'Restaurants');
      const checking = await openAccount(ledger);
      await writeTransactions(ledger, {
        accountId: checking,
        categoryId: restaurants,
        count: 3,
      });
      await writeRuleSettingCategory(ledger, restaurants);
      const before = await othersRows();

      await request(ledger.server)
        .post(`${CATEGORIES}/${restaurants}/deletion`)
        .send({ targetCategoryId: null })
        .expect(200);

      expect(await othersRows()).toEqual(before);
      expect(before.references).toEqual({
        transactions: 5,
        monthlyBudgets: 1,
        payees: 2,
        ruleActions: 1,
        templateMappings: 1,
      });
      expect(
        await ledger.db.transaction.count({
          where: { userId: FIXED_USER_ID, categoryId: null, kind: 'REGULAR' },
        }),
      ).toBe(3);
    });

    it('deletes a group of the user and nothing of the other user', async () => {
      const food = await group('Food');
      await category(food, 'Restaurants');
      const before = await othersRows();
      await request(ledger.server)
        .post(`${GROUPS}/${food}/deletion`)
        .send({ targetCategoryId: null })
        .expect(200);
      expect(await othersRows()).toEqual(before);
    });
  });

  describe('raw queries (D-130)', () => {
    /** What a repository call ended with: the value it gave, or the error it threw. */
    type Outcome = { value?: unknown; error?: unknown };

    /** Runs `fn` as the fixed user and answers how long it took. */
    const timed = async (
      fn: () => Promise<unknown>,
    ): Promise<Outcome & { ms: number }> => {
      const started = Date.now();
      const outcome = await asUser(ledger, FIXED_USER_ID, () =>
        fn().then<Outcome, Outcome>(
          (value) => ({ value }),
          (error: unknown) => ({ error }),
        ),
      );
      return { ...outcome, ms: Date.now() - started };
    };

    it("the category lock neither finds nor waits for another user's category", async () => {
      // The other user holds the lock on their category; the fixed user asks
      // to delete it, and to delete one of their own with it as the target.
      const home = await group('Home');
      const rent = await category(home, 'Rent');
      await holdRowLock(ledger.db, 'Category', othersRestaurants, async () => {
        const asCategory = await timed(() =>
          repository.withCategoryDeletion(othersRestaurants, null, () =>
            Promise.resolve('locked'),
          ),
        );
        expect(asCategory.error).toBeInstanceOf(CategoryMissingError);
        expect(asCategory.ms).toBeLessThan(NO_WAIT_MS);

        const asTarget = await timed(() =>
          repository.withCategoryDeletion(rent, othersRestaurants, (d) =>
            Promise.resolve(d.target),
          ),
        );
        expect(asTarget).toMatchObject({ value: null });
        expect(asTarget.ms).toBeLessThan(NO_WAIT_MS);
      });
    });

    it("the group lock neither finds nor waits for another user's group, nor its categories", async () => {
      const spare = await group('Spare');
      await holdRowLock(ledger.db, 'CategoryGroup', othersGroup, async () => {
        const asGroup = await timed(() =>
          repository.withGroupDeletion(othersGroup, null, () =>
            Promise.resolve('locked'),
          ),
        );
        expect(asGroup.error).toBeInstanceOf(CategoryGroupMissingError);
        expect(asGroup.ms).toBeLessThan(NO_WAIT_MS);
      });
      await holdRowLock(ledger.db, 'Category', othersRestaurants, async () => {
        const asTarget = await timed(() =>
          repository.withGroupDeletion(spare, othersRestaurants, (d) =>
            Promise.resolve([d.categories, d.target]),
          ),
        );
        expect(asTarget).toMatchObject({ value: [[], null] });
        expect(asTarget.ms).toBeLessThan(NO_WAIT_MS);
      });
    });
  });
});
