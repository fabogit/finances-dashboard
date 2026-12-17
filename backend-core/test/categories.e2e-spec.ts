import { Logger } from '@nestjs/common';
import request from 'supertest';
import { toNameKey } from '../src/common/name-key.js';
import {
  asUser,
  createLedgerApp,
  FIXED_USER_ID,
  LedgerApp,
  resetWithFixedUser,
} from './support/ledger.js';
import {
  MONTHS_2026,
  openAccount,
  referencesTo,
  writeBudgets,
  writePayees,
  writeRuleSettingCategory,
  writeTemplate,
  writeTransactions,
} from './support/categories.js';

const GROUPS = '/api/v1/category-groups';
const CATEGORIES = '/api/v1/categories';
const MISSING_ID = '00000000-0000-4000-8000-000000000000';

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

interface DeletionBody {
  categoryId: string;
  targetCategoryId: string | null;
  counts: {
    transactions: number;
    monthlyBudgets: number;
    payees: number;
    ruleActions: number;
    templateMappings: number;
  };
  warnings: string[];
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

  const patchCategory = (id: string, body: object) =>
    request(ledger.server).patch(`${CATEGORIES}/${id}`).send(body);

  const previewDeletion = (id: string, targetCategoryId: string | null) =>
    request(ledger.server)
      .post(`${CATEGORIES}/${id}/deletion/preview`)
      .send({ targetCategoryId });

  const confirmDeletion = (id: string, targetCategoryId: string | null) =>
    request(ledger.server)
      .post(`${CATEGORIES}/${id}/deletion`)
      .send({ targetCategoryId });

  /**
   * The situation of CAT-4: "Food › Restaurants" with 230 transactions,
   * monthly budgets for the 12 months of 2026, 8 payees whose default is
   * "Restaurants" and 3 rules that set it (one of them with a second action),
   * and "General › Expenses" with budgets of its own.
   */
  const restaurantsSituation = async () => {
    const food = await group('Food');
    const general = await group('General');
    const restaurants = await category(food, 'Restaurants');
    const expenses = await category(general, 'Expenses');
    const checking = await openAccount(ledger);
    await writeTransactions(ledger, {
      accountId: checking,
      categoryId: restaurants,
      count: 230,
    });
    await writeBudgets(ledger, restaurants, MONTHS_2026);
    const expensesBudgets = await writeBudgets(
      ledger,
      expenses,
      ['2026-11-01', '2026-12-01'],
      50000,
    );
    await writePayees(ledger, {
      prefix: 'Trattoria',
      count: 8,
      defaultCategoryId: restaurants,
    });
    const rules = [
      await writeRuleSettingCategory(ledger, restaurants, { withNotes: true }),
      await writeRuleSettingCategory(ledger, restaurants),
      await writeRuleSettingCategory(ledger, restaurants),
    ];
    return { food, restaurants, expenses, checking, expensesBudgets, rules };
  };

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

  describe('renaming', () => {
    const renameGroup = (id: string, body: object) =>
      request(ledger.server).patch(`${GROUPS}/${id}`).send(body);
    it('renames a group and answers it with its categories', async () => {
      const home = await group('Home');
      await category(home, 'Rent');
      const res = await renameGroup(home, { name: ' House ' }).expect(200);
      expect(res.body).toMatchObject({
        id: home,
        name: 'House',
        isIncome: false,
        categories: [{ name: 'Rent' }],
      });
    });

    it("CAT-9: refuses a rename to another group's name, ignoring case", async () => {
      await group('Home');
      const car = await group('Car');
      const res = await renameGroup(car, { name: 'HOME' }).expect(409);
      expect((res.body as ErrorBody).error).toBe('CATEGORY_GROUP_NAME_TAKEN');
      expect(await paths()).toEqual(['Car', 'Home']);
    });

    it('renames a group changing only the case of its name', async () => {
      const home = await group('Home');
      await renameGroup(home, { name: 'HOME' }).expect(200);
      expect(await paths()).toEqual(['HOME']);
    });

    it('refuses to change the side of a group, whatever the value (D-74)', async () => {
      const home = await group('Home');
      for (const isIncome of [true, false]) {
        const res = await renameGroup(home, { isIncome }).expect(400);
        expect((res.body as ErrorBody).message).toContain(
          'isIncome: cannot be changed after the group is created (D-74)',
        );
      }
      expect((await tree())[0].isIncome).toBe(false);
    });

    it('changes nothing with an empty body', async () => {
      const home = await group('Home');
      const before = (await tree())[0];
      const res = await renameGroup(home, {}).expect(200);
      expect(res.body).toEqual(before);
    });

    it('answers 404 to a group that does not exist, 400 to an id that is not one', async () => {
      const missing = await renameGroup(MISSING_ID, { name: 'A' }).expect(404);
      expect(missing.body).toMatchObject({
        error: 'CATEGORY_GROUP_NOT_FOUND',
        message: 'Category group not found',
      });
      await renameGroup('not-a-uuid', { name: 'A' }).expect(400);
    });

    it('renames a category, and refuses a name its group already has (D-75)', async () => {
      const home = await group('Home');
      const rent = await category(home, 'Rent');
      await category(home, 'Other');
      const res = await patchCategory(rent, { name: 'Mortgage' }).expect(200);
      expect(res.body).toMatchObject({ id: rent, name: 'Mortgage' });
      const taken = await patchCategory(rent, { name: 'other ' }).expect(409);
      expect((taken.body as ErrorBody).error).toBe('CATEGORY_NAME_TAKEN');
      expect(await paths()).toEqual(['Home › Mortgage', 'Home › Other']);
    });

    it('answers 404 to a category that does not exist', async () => {
      const res = await patchCategory(MISSING_ID, { name: 'A' }).expect(404);
      expect(res.body).toMatchObject({
        error: 'CATEGORY_NOT_FOUND',
        message: 'Category not found',
      });
    });
  });

  describe('CAT-8 · A bootstrap category can be renamed and deleted', () => {
    /** "Food › Groceries" as the bootstrap creates it, with its systemKey. */
    const bootstrapGroceries = async (): Promise<string> => {
      const food = await group('Food');
      return asUser(ledger, FIXED_USER_ID, async (prisma) => {
        const row = await prisma.category.create({
          data: {
            userId: FIXED_USER_ID,
            groupId: food,
            name: 'Groceries',
            nameKey: toNameKey('Groceries'),
            expenseType: 'NEEDS',
            systemKey: 'GROCERIES',
          },
        });
        return row.id;
      });
    };

    it('keeps the systemKey when renamed', async () => {
      const groceries = await bootstrapGroceries();
      const res = await request(ledger.server)
        .patch(`${CATEGORIES}/${groceries}`)
        .send({ name: 'Food shopping' })
        .expect(200);
      expect(res.body).toMatchObject({
        name: 'Food shopping',
        systemKey: 'GROCERIES',
      });
      expect(await paths()).toEqual(['Food › Food shopping']);
    });

    it('is deleted like any other category', async () => {
      const groceries = await bootstrapGroceries();
      await confirmDeletion(groceries, null).expect(200);
      expect(await paths()).toEqual(['Food']);
    });
  });

  describe('CAT-10 · Moving a category to another group', () => {
    it('moves "Home › Internet" to "Bills" with its transactions and budget', async () => {
      const home = await group('Home');
      const bills = await group('Bills');
      const internet = await category(home, 'Internet');
      const checking = await openAccount(ledger);
      const transactions = await writeTransactions(ledger, {
        accountId: checking,
        categoryId: internet,
        count: 12,
      });
      const [november] = await writeBudgets(ledger, internet, ['2026-11-01']);

      const res = await patchCategory(internet, { groupId: bills }).expect(200);

      expect(res.body).toMatchObject({ id: internet, groupId: bills });
      expect(await paths()).toEqual(['Bills › Internet', 'Home']);
      const moved = await ledger.db.transaction.findMany({
        where: { categoryId: internet },
        select: { id: true },
      });
      expect(moved.map((t) => t.id).sort()).toEqual([...transactions].sort());
      const budgets = await ledger.db.monthlyBudget.findMany({
        where: { categoryId: internet },
      });
      expect(budgets.map((b) => [b.id, b.amount])).toEqual([[november, 30000]]);
    });

    it('stays where it is when moved to its own group', async () => {
      const home = await group('Home');
      const internet = await category(home, 'Internet');
      await patchCategory(internet, { groupId: home }).expect(200);
      expect(await paths()).toEqual(['Home › Internet']);
    });

    it('refuses a group that is not one of the user, a category included', async () => {
      const home = await group('Home');
      const internet = await category(home, 'Internet');
      const rent = await category(home, 'Rent');
      for (const groupId of [MISSING_ID, rent]) {
        const res = await patchCategory(internet, { groupId }).expect(422);
        expect((res.body as ErrorBody).error).toBe('GROUP_NOT_FOUND');
      }
      expect(await paths()).toEqual(['Home › Internet', 'Home › Rent']);
    });

    it('CAT-12: refuses a move into a group that has the name', async () => {
      const home = await group('Home');
      const car = await group('Car');
      await category(home, 'Other');
      const carOther = await category(car, 'Other');
      const res = await patchCategory(carOther, { groupId: home }).expect(409);
      expect((res.body as ErrorBody).error).toBe('CATEGORY_NAME_TAKEN');
      expect(await paths()).toEqual(['Car › Other', 'Home › Other']);
    });

    it('moves and renames in one request', async () => {
      const home = await group('Home');
      const bills = await group('Bills');
      const internet = await category(home, 'Internet');
      await patchCategory(internet, { groupId: bills, name: 'Fibre' }).expect(
        200,
      );
      expect(await paths()).toEqual(['Bills › Fibre', 'Home']);
    });
  });

  describe('CAT-13 · Income and spending do not mix', () => {
    it('refuses to move "Salary" to "Home", or "Rent" to "Income"', async () => {
      const income = await group('Income', true);
      const home = await group('Home');
      const salary = await category(income, 'Salary');
      const rent = await category(home, 'Rent');
      const res = await patchCategory(salary, { groupId: home }).expect(422);
      expect(res.body).toMatchObject({
        error: 'INCOME_SPENDING_MISMATCH',
        message:
          'groupId: a category never moves between an income group and a spending group (D-74)',
      });
      await patchCategory(rent, { groupId: income }).expect(422);
      expect(await paths()).toEqual(['Home › Rent', 'Income › Salary']);
    });

    it('moves an income category to another income group', async () => {
      const income = await group('Income', true);
      const work = await group('Work', true);
      const salary = await category(income, 'Salary');
      await patchCategory(salary, { groupId: work }).expect(200);
      expect(await paths()).toEqual(['Income', 'Work › Salary']);
    });
  });

  describe('50/30/20 classification (D-62)', () => {
    it('sets, keeps and clears the expenseType of a category', async () => {
      const home = await group('Home');
      const rent = await category(home, 'Rent');
      const set = await patchCategory(rent, { expenseType: 'NEEDS' });
      expect((set.body as CategoryBody).expenseType).toBe('NEEDS');
      const renamed = await patchCategory(rent, { name: 'Mortgage' });
      expect((renamed.body as CategoryBody).expenseType).toBe('NEEDS');
      const cleared = await patchCategory(rent, { expenseType: null });
      expect((cleared.body as CategoryBody).expenseType).toBeNull();
    });

    it('keeps the classification when the category moves', async () => {
      const home = await group('Home');
      const bills = await group('Bills');
      const rent = await category(home, 'Rent');
      await patchCategory(rent, { expenseType: 'NEEDS' }).expect(200);
      const moved = await patchCategory(rent, { groupId: bills }).expect(200);
      expect((moved.body as CategoryBody).expenseType).toBe('NEEDS');
    });

    it('refuses a classification on an income category, and takes null', async () => {
      const income = await group('Income', true);
      const salary = await category(income, 'Salary');
      const res = await patchCategory(salary, { expenseType: 'SAVINGS' });
      expect(res.status).toBe(422);
      expect((res.body as ErrorBody).error).toBe('EXPENSE_TYPE_ON_INCOME');
      await patchCategory(salary, { expenseType: null }).expect(200);
    });

    it('refuses a value that is not a classification', async () => {
      const home = await group('Home');
      const rent = await category(home, 'Rent');
      const res = await patchCategory(rent, { expenseType: 'LUXURY' });
      expect(res.status).toBe(400);
      expect((res.body as ErrorBody).message).toContain('expenseType');
    });
  });

  describe('CAT-4 · Deletion preview', () => {
    it('counts what points to "Restaurants", warns about the budgets, and changes nothing', async () => {
      const { restaurants, expenses } = await restaurantsSituation();
      const before = await referencesTo(ledger.db, restaurants);
      const expensesBefore = await referencesTo(ledger.db, expenses);

      const res = await previewDeletion(restaurants, expenses).expect(200);

      expect(res.body).toEqual({
        categoryId: restaurants,
        targetCategoryId: expenses,
        counts: {
          transactions: 230,
          monthlyBudgets: 12,
          payees: 8,
          ruleActions: 3,
          templateMappings: 0,
        },
        warnings: ['MONTHLY_BUDGETS_DELETED'],
      });
      expect(await referencesTo(ledger.db, restaurants)).toEqual(before);
      expect(await referencesTo(ledger.db, expenses)).toEqual(expensesBefore);
      expect(await paths()).toEqual([
        'Food › Restaurants',
        'General › Expenses',
      ]);
    });

    it('warns that the rule actions go when there is no target (D-76)', async () => {
      const { restaurants } = await restaurantsSituation();
      const res = await previewDeletion(restaurants, null).expect(200);
      expect((res.body as DeletionBody).targetCategoryId).toBeNull();
      expect((res.body as DeletionBody).warnings).toEqual([
        'MONTHLY_BUDGETS_DELETED',
        'RULE_ACTIONS_REMOVED',
      ]);
    });

    it('shows every count at zero for a category nothing points to', async () => {
      const home = await group('Home');
      const spare = await category(home, 'Spare');
      const res = await previewDeletion(spare, null).expect(200);
      expect(res.body).toMatchObject({
        counts: {
          transactions: 0,
          monthlyBudgets: 0,
          payees: 0,
          ruleActions: 0,
          templateMappings: 0,
        },
        warnings: [],
      });
    });

    it('requires the choice of a target, null for none', async () => {
      const home = await group('Home');
      const spare = await category(home, 'Spare');
      const res = await request(ledger.server)
        .post(`${CATEGORIES}/${spare}/deletion/preview`)
        .send({})
        .expect(400);
      expect((res.body as ErrorBody).message).toContain('targetCategoryId');
    });

    it('refuses the category itself, a missing category, and a group as the target', async () => {
      const home = await group('Home');
      const spare = await category(home, 'Spare');
      const self = await previewDeletion(spare, spare).expect(422);
      expect(self.body).toMatchObject({
        error: 'DELETION_TARGET_IS_SELF',
        message: 'targetCategoryId: the target is the category being deleted',
      });
      for (const target of [MISSING_ID, home]) {
        const res = await previewDeletion(spare, target).expect(422);
        expect(res.body).toMatchObject({
          error: 'DELETION_TARGET_NOT_FOUND',
          message: 'targetCategoryId: no category of the user has this id',
        });
      }
    });

    it('answers 404 to a category that does not exist', async () => {
      const res = await previewDeletion(MISSING_ID, null).expect(404);
      expect((res.body as ErrorBody).error).toBe('CATEGORY_NOT_FOUND');
    });
  });

  describe('CAT-13 · Income and spending do not mix, in a deletion', () => {
    it('refuses to preview deleting "Salary" with target "Home › Rent"', async () => {
      const income = await group('Income', true);
      const home = await group('Home');
      const salary = await category(income, 'Salary');
      const rent = await category(home, 'Rent');
      const res = await previewDeletion(salary, rent).expect(422);
      expect(res.body).toMatchObject({
        error: 'INCOME_SPENDING_MISMATCH',
        message:
          'targetCategoryId: a deletion never moves the contents of a category across the income/spending line (D-74)',
      });
    });
  });

  describe('CAT-15 · Template mappings follow a deletion', () => {
    it('counts the 2 template mappings in the preview', async () => {
      const food = await group('Food');
      const restaurants = await category(food, 'Restaurants');
      const eatingOut = await category(food, 'Eating out');
      await writeTemplate(ledger, 'Fineco account', {
        Ristoranti: restaurants,
        Bar: restaurants,
      });
      const res = await previewDeletion(restaurants, eatingOut).expect(200);
      expect((res.body as DeletionBody).counts.templateMappings).toBe(2);
      expect((res.body as DeletionBody).warnings).toEqual([]);
      const none = await previewDeletion(restaurants, null).expect(200);
      expect((none.body as DeletionBody).warnings).toEqual([
        'TEMPLATE_MAPPINGS_REMOVED',
      ]);
    });
  });

  describe('CAT-5 · Deletion with a target', () => {
    it('moves everything to "Expenses", deletes the budgets of "Restaurants" and the category', async () => {
      const { restaurants, expenses, expensesBudgets, rules } =
        await restaurantsSituation();
      const budgetsOfExpenses = await ledger.db.monthlyBudget.findMany({
        where: { categoryId: expenses },
        orderBy: { month: 'asc' },
      });
      const preview = await previewDeletion(restaurants, expenses).expect(200);

      const res = await confirmDeletion(restaurants, expenses).expect(200);

      expect(res.body).toEqual(preview.body);
      expect(await referencesTo(ledger.db, restaurants)).toEqual({
        transactions: 0,
        monthlyBudgets: 0,
        payees: 0,
        ruleActions: 0,
        templateMappings: 0,
      });
      expect(await referencesTo(ledger.db, expenses)).toEqual({
        transactions: 230,
        monthlyBudgets: 2,
        payees: 8,
        ruleActions: 3,
        templateMappings: 0,
      });
      const actions = await ledger.db.ruleAction.findMany({
        where: { ruleId: { in: rules }, type: 'SET_CATEGORY' },
      });
      expect(actions.map((a) => a.categoryId)).toEqual([
        expenses,
        expenses,
        expenses,
      ]);
      // The budgets of "Expenses" are not changed (D-29).
      expect(
        await ledger.db.monthlyBudget.findMany({
          where: { categoryId: expenses },
          orderBy: { month: 'asc' },
        }),
      ).toEqual(budgetsOfExpenses);
      expect(budgetsOfExpenses.map((b) => b.id).sort()).toEqual(
        [...expensesBudgets].sort(),
      );
      expect(await paths()).toEqual(['Food', 'General › Expenses']);
    });

    it('answers 404 to a category that does not exist, and to one already deleted', async () => {
      const { restaurants, expenses } = await restaurantsSituation();
      await confirmDeletion(restaurants, expenses).expect(200);
      const again = await confirmDeletion(restaurants, expenses).expect(404);
      expect((again.body as ErrorBody).error).toBe('CATEGORY_NOT_FOUND');
      await confirmDeletion(MISSING_ID, null).expect(404);
    });

    it('refuses a target that the preview refuses, and changes nothing', async () => {
      const { restaurants, food } = await restaurantsSituation();
      const before = await referencesTo(ledger.db, restaurants);
      for (const [target, error] of [
        [restaurants, 'DELETION_TARGET_IS_SELF'],
        [MISSING_ID, 'DELETION_TARGET_NOT_FOUND'],
        [food, 'DELETION_TARGET_NOT_FOUND'],
      ]) {
        const res = await confirmDeletion(restaurants, target).expect(422);
        expect((res.body as ErrorBody).error).toBe(error);
      }
      expect(await referencesTo(ledger.db, restaurants)).toEqual(before);
    });
  });

  describe('CAT-6 · Deletion without a target', () => {
    it('uncategorises, removes the rule actions but keeps the rules, deletes the budgets', async () => {
      const { restaurants, checking, rules } = await restaurantsSituation();

      const res = await confirmDeletion(restaurants, null).expect(200);

      expect(res.body).toEqual({
        categoryId: restaurants,
        targetCategoryId: null,
        counts: {
          transactions: 230,
          monthlyBudgets: 12,
          payees: 8,
          ruleActions: 3,
          templateMappings: 0,
        },
        warnings: ['MONTHLY_BUDGETS_DELETED', 'RULE_ACTIONS_REMOVED'],
      });
      expect(
        await ledger.db.transaction.count({
          where: { accountId: checking, kind: 'REGULAR', categoryId: null },
        }),
      ).toBe(230);
      expect(
        await ledger.db.payee.count({ where: { defaultCategoryId: null } }),
      ).toBe(8);
      // The rules stay; the one that had only "set category" has no action.
      const kept = await ledger.db.rule.findMany({
        where: { id: { in: rules } },
        select: { id: true, actions: { select: { type: true } } },
      });
      expect(kept).toHaveLength(3);
      const actionsOf = new Map(
        kept.map((r) => [r.id, r.actions.map((a) => a.type)]),
      );
      expect(actionsOf.get(rules[0])).toEqual(['SET_NOTES']);
      expect(actionsOf.get(rules[1])).toEqual([]);
      expect(actionsOf.get(rules[2])).toEqual([]);
      // No rule sets "uncategorised" (D-76).
      expect(
        await ledger.db.ruleAction.count({
          where: { type: 'SET_CATEGORY', categoryId: null },
        }),
      ).toBe(0);
      expect(await ledger.db.monthlyBudget.count()).toBe(2);
      expect(await paths()).toEqual(['Food', 'General › Expenses']);
    });
  });

  describe('CAT-13 · Income and spending do not mix, in a confirmed deletion', () => {
    it('refuses to delete "Salary" with target "Home › Rent", and changes nothing', async () => {
      const income = await group('Income', true);
      const home = await group('Home');
      const salary = await category(income, 'Salary');
      const rent = await category(home, 'Rent');
      const checking = await openAccount(ledger);
      await writeTransactions(ledger, {
        accountId: checking,
        categoryId: salary,
        count: 2,
        amount: 200000,
      });
      const res = await confirmDeletion(salary, rent).expect(422);
      expect((res.body as ErrorBody).error).toBe('INCOME_SPENDING_MISMATCH');
      expect((await referencesTo(ledger.db, salary)).transactions).toBe(2);
      expect(await paths()).toEqual(['Home › Rent', 'Income › Salary']);
    });

    it('deletes "Salary" with target another income category', async () => {
      const income = await group('Income', true);
      const work = await group('Work', true);
      const salary = await category(income, 'Salary');
      const wages = await category(work, 'Wages');
      const checking = await openAccount(ledger);
      await writeTransactions(ledger, {
        accountId: checking,
        categoryId: salary,
        count: 2,
        amount: 200000,
      });
      await confirmDeletion(salary, wages).expect(200);
      expect((await referencesTo(ledger.db, wages)).transactions).toBe(2);
    });
  });

  describe('CAT-15 · Template mappings follow a deletion, confirmed', () => {
    it('moves the mappings to "Eating out", then removes them with no target', async () => {
      const food = await group('Food');
      const restaurants = await category(food, 'Restaurants');
      const eatingOut = await category(food, 'Eating out');
      const template = await writeTemplate(ledger, 'Fineco account', {
        Ristoranti: restaurants,
        Bar: restaurants,
      });
      const mappings = () =>
        ledger.db.importTemplateCategoryMapping.findMany({
          where: { templateId: template },
          orderBy: { bankCategory: 'asc' },
          select: { bankCategory: true, categoryId: true },
        });

      await confirmDeletion(restaurants, eatingOut).expect(200);
      expect(await mappings()).toEqual([
        { bankCategory: 'Bar', categoryId: eatingOut },
        { bankCategory: 'Ristoranti', categoryId: eatingOut },
      ]);

      const res = await confirmDeletion(eatingOut, null).expect(200);
      expect((res.body as DeletionBody).counts.templateMappings).toBe(2);
      expect((res.body as DeletionBody).warnings).toEqual([
        'TEMPLATE_MAPPINGS_REMOVED',
      ]);
      expect(await mappings()).toEqual([]);
      expect(
        await ledger.db.importTemplate.count({ where: { id: template } }),
      ).toBe(1);
    });
  });
});
