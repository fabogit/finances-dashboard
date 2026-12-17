import { Logger } from '@nestjs/common';
import request from 'supertest';
import {
  createLedgerApp,
  LedgerApp,
  resetWithFixedUser,
} from './support/ledger.js';

const GROUPS = '/api/v1/category-groups';
const CATEGORIES = '/api/v1/categories';

interface CategoryBody {
  id: string;
  groupId: string;
  name: string;
  expenseType: string | null;
  systemKey: string | null;
}

interface GroupBody {
  id: string;
  name: string;
  isIncome: boolean;
  categories: CategoryBody[];
}

interface ErrorBody {
  error: string;
  message: string;
}

// The examples of the categories flow (documents/flows/categories.md), on the
// real application; what only later issues create through the API
// (transactions, payees, rules, template mappings, monthly budgets) is written
// at the data level through the scoped client (test/support/categories.ts).
describe('Categories (E2E)', () => {
  let ledger: LedgerApp;

  const createGroup = (name: string, isIncome = false) =>
    request(ledger.server).post(GROUPS).send({ name, isIncome });

  /** Creates a group through the API and answers its id. */
  const group = async (name: string, isIncome = false): Promise<string> =>
    ((await createGroup(name, isIncome).expect(201)).body as GroupBody).id;

  const createCategory = (
    groupId: string,
    name: string,
    expenseType?: string,
  ) =>
    request(ledger.server)
      .post(CATEGORIES)
      .send({ groupId, name, expenseType });

  /** Creates a category through the API and answers its id. */
  const category = async (groupId: string, name: string): Promise<string> =>
    ((await createCategory(groupId, name).expect(201)).body as CategoryBody).id;

  const tree = async (): Promise<GroupBody[]> =>
    (await request(ledger.server).get(GROUPS).expect(200)).body as GroupBody[];

  /** The tree as "Group › Category" names, for a readable comparison. */
  const paths = async (): Promise<string[]> =>
    (await tree()).flatMap((g) =>
      g.categories.length === 0
        ? [g.name]
        : g.categories.map((c) => `${g.name} › ${c.name}`),
    );

  beforeAll(async () => {
    ledger = await createLedgerApp(new Date('2026-11-10T12:00:00.000Z'));
  });

  beforeEach(async () => {
    await resetWithFixedUser(ledger.db);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await ledger.app.close();
    await ledger.db.$disconnect();
  });

  describe('category groups', () => {
    it('creates a group, trimmed, with no categories', async () => {
      const res = await createGroup('  Home ').expect(201);
      const body = res.body as GroupBody;
      expect(body).toMatchObject({
        name: 'Home',
        isIncome: false,
        categories: [],
      });
      expect(body.id).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('lists the groups by name ignoring case', async () => {
      await createGroup('home');
      await createGroup('Car');
      await createGroup('Income', true);
      const res = await request(ledger.server).get(GROUPS).expect(200);
      expect(
        (res.body as GroupBody[]).map((g) => [g.name, g.isIncome]),
      ).toEqual([
        ['Car', false],
        ['home', false],
        ['Income', true],
      ]);
    });

    it('requires isIncome when a group is created', async () => {
      const res = await request(ledger.server)
        .post(GROUPS)
        .send({ name: 'Home' })
        .expect(400);
      expect((res.body as { message: string }).message).toContain('isIncome');
    });
  });

  describe('CAT-9 · Duplicate group names', () => {
    it('refuses "Home" twice, and "home " too', async () => {
      await createGroup('Home').expect(201);
      const twice = await createGroup('Home').expect(409);
      expect(twice.body).toMatchObject({
        error: 'CATEGORY_GROUP_NAME_TAKEN',
        message: 'name: a category group with this name already exists',
      });
      const lower = await createGroup('home ').expect(409);
      expect((lower.body as { error: string }).error).toBe(
        'CATEGORY_GROUP_NAME_TAKEN',
      );
      const list = await request(ledger.server).get(GROUPS).expect(200);
      expect((list.body as GroupBody[]).map((g) => g.name)).toEqual(['Home']);
    });
  });

  describe('categories', () => {
    it('creates a category in a group, trimmed and not classified', async () => {
      const home = await group('Home');
      const res = await createCategory(home, ' Utilities ').expect(201);
      expect(res.body).toMatchObject({
        groupId: home,
        name: 'Utilities',
        expenseType: null,
        systemKey: null,
      });
    });

    it('creates a category with its 50/30/20 classification (D-62)', async () => {
      const home = await group('Home');
      const res = await createCategory(home, 'Rent', 'NEEDS').expect(201);
      expect((res.body as CategoryBody).expenseType).toBe('NEEDS');
    });

    it('reads the tree: groups and their categories by name ignoring case', async () => {
      const home = await group('Home');
      const car = await group('car');
      await category(home, 'utilities');
      await category(home, 'Internet');
      await category(car, 'Fuel');
      await group('Bills');
      expect(await paths()).toEqual([
        'Bills',
        'car › Fuel',
        'Home › Internet',
        'Home › utilities',
      ]);
    });

    it('answers 422 GROUP_NOT_FOUND for a group that does not exist', async () => {
      const res = await createCategory(
        '00000000-0000-4000-8000-000000000000',
        'Utilities',
      ).expect(422);
      expect(res.body).toMatchObject({
        error: 'GROUP_NOT_FOUND',
        message: 'groupId: no category group of the user has this id',
      });
    });

    it('refuses a classification on an income category (D-62, D-74)', async () => {
      const income = await group('Income', true);
      const res = await createCategory(income, 'Salary', 'NEEDS').expect(422);
      expect(res.body).toMatchObject({
        error: 'EXPENSE_TYPE_ON_INCOME',
        message:
          'expenseType: only a category of a spending group has a 50/30/20 classification',
      });
      expect(await paths()).toEqual(['Income']);
    });
  });

  describe('CAT-2 · No third level', () => {
    it('refuses a category inside a category', async () => {
      const home = await group('Home');
      const utilities = await category(home, 'Utilities');
      const res = await createCategory(utilities, 'Electricity').expect(422);
      expect((res.body as ErrorBody).error).toBe('GROUP_NOT_FOUND');
      expect(await paths()).toEqual(['Home › Utilities']);
    });
  });

  describe('CAT-12 · Category names are unique per group', () => {
    it('allows "Other" in two groups, not "other" twice in one', async () => {
      const home = await group('Home');
      const car = await group('Car');
      await category(home, 'Other');
      await createCategory(car, 'Other').expect(201);
      const res = await createCategory(home, 'other').expect(409);
      expect(res.body).toMatchObject({
        error: 'CATEGORY_NAME_TAKEN',
        message: 'name: the group already has a category with this name',
      });
      expect(await paths()).toEqual(['Car › Other', 'Home › Other']);
    });
  });
});
