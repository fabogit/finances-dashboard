import { HttpException } from '@nestjs/common';
import { Category, CategoryGroup } from '@prisma/client';
import {
  CategoryBusyError,
  CategoryGroupMissingError,
  CategoryMissingError,
  CategoryNameTakenError,
} from './categories.errors.js';
import {
  CategoriesRepository,
  CategoryDeletion,
  CategorySide,
  GroupDeletion,
  NO_REFERENCES,
  ReferenceCounts,
} from './categories.repository.js';
import { CategoriesService } from './categories.service.js';

const USER_ID = '3f2b8c1a-6d4e-4b7a-9c05-1e8f7a2d5b90';
const FOOD = '1a2b3c4d-0000-4000-8000-000000000001';
const TRANSPORT = '1a2b3c4d-0000-4000-8000-000000000002';
const SALARY = '1a2b3c4d-0000-4000-8000-000000000003';
const RESTAURANTS = '5e6f7a8b-0000-4000-8000-00000000000a';
const GROCERIES = '5e6f7a8b-0000-4000-8000-00000000000b';
const FUEL = '5e6f7a8b-0000-4000-8000-00000000000c';
const WAGES = '5e6f7a8b-0000-4000-8000-00000000000d';

const group = (id: string, name: string, isIncome = false): CategoryGroup => ({
  id,
  userId: USER_ID,
  name,
  nameKey: name.toLowerCase(),
  isIncome,
  createdAt: new Date('2026-03-01T10:00:00.000Z'),
  updatedAt: new Date('2026-03-01T10:00:00.000Z'),
});

const side = (
  id: string,
  groupId: string,
  name: string,
  isIncome = false,
): CategorySide => ({ id, groupId, name, isIncome });

const counts = (values: Partial<ReferenceCounts>): ReferenceCounts => ({
  ...NO_REFERENCES,
  ...values,
});

/**
 * A locked deletion that answers what the test sets and records its writes,
 * with no database.
 */
function fakeDeletion(
  categories: CategorySide[],
  target: CategorySide | null | undefined,
  moved: ReferenceCounts = NO_REFERENCES,
  read = new Map<string, ReferenceCounts>(),
) {
  return {
    categories,
    target,
    countReferences: vi.fn(() => Promise.resolve(read)),
    moveReferences: vi.fn(() => Promise.resolve(moved)),
    deleteCategories: vi.fn(() => Promise.resolve()),
  } satisfies CategoryDeletion;
}

function fakeGroupDeletion(
  of: CategoryGroup,
  deletion: ReturnType<typeof fakeDeletion>,
) {
  return {
    ...deletion,
    group: of,
    deleteGroup: vi.fn(() => Promise.resolve()),
  } satisfies GroupDeletion;
}

/** A repository whose deletions run the work on the given fakes. */
const repositoryWith = (
  locked: {
    category?: ReturnType<typeof fakeDeletion>;
    group?: ReturnType<typeof fakeGroupDeletion>;
  },
  fail?: Error,
) => ({
  withCategoryDeletion: vi.fn(
    <T>(
      _id: string,
      _target: string | null,
      work: (d: CategoryDeletion) => Promise<T>,
    ) => (fail ? Promise.reject(fail) : work(locked.category!)),
  ),
  withGroupDeletion: vi.fn(
    <T>(
      _id: string,
      _target: string | null,
      work: (d: GroupDeletion) => Promise<T>,
    ) => (fail ? Promise.reject(fail) : work(locked.group!)),
  ),
  findCategory: vi.fn((): Promise<Category | null> => Promise.resolve(null)),
  findGroup: vi.fn((): Promise<CategoryGroup | null> => Promise.resolve(null)),
  findGroupOf: vi.fn((): Promise<CategoryGroup | null> =>
    Promise.resolve(null),
  ),
  updateCategory: vi.fn((): Promise<Category> =>
    Promise.reject(fail ?? new Error('no write')),
  ),
});

const serviceWith = (repository: ReturnType<typeof repositoryWith>) =>
  new CategoriesService(repository as unknown as CategoriesRepository);

/** The status and the code of an HTTP exception a call rejects with. */
const failure = async (promise: Promise<unknown>) => {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(error instanceof HttpException)) throw error;
  return {
    status: error.getStatus(),
    error: (error.getResponse() as { error: string }).error,
  };
};

describe('CategoriesService', () => {
  describe('the target of a category deletion is checked before any write', () => {
    const restaurants = side(RESTAURANTS, FOOD, 'Restaurants');

    it.each([
      [
        'the category itself',
        RESTAURANTS,
        restaurants,
        'DELETION_TARGET_IS_SELF',
      ],
      [
        'a target that is not found',
        GROCERIES,
        null,
        'UNKNOWN_DELETION_TARGET',
      ],
      [
        'a target on the other side (D-74)',
        WAGES,
        side(WAGES, SALARY, 'Wages', true),
        'INCOME_SPENDING_MISMATCH',
      ],
    ])('%s', async (_, targetId, target, error) => {
      const deletion = fakeDeletion([restaurants], target);
      const service = serviceWith(repositoryWith({ category: deletion }));

      expect(
        await failure(
          service.confirmCategoryDeletion(RESTAURANTS, {
            targetCategoryId: targetId,
          }),
        ),
      ).toEqual({ status: 422, error });
      expect(deletion.moveReferences).not.toHaveBeenCalled();
      expect(deletion.deleteCategories).not.toHaveBeenCalled();
    });

    it('answers the counts of the writes, with the warnings of what it dropped', async () => {
      const moved = counts({
        transactions: 3,
        monthlyBudgets: 2,
        ruleActions: 1,
      });
      const deletion = fakeDeletion([restaurants], undefined, moved);

      const result = await serviceWith(
        repositoryWith({ category: deletion }),
      ).confirmCategoryDeletion(RESTAURANTS, { targetCategoryId: null });

      expect(result).toEqual({
        categoryId: RESTAURANTS,
        targetCategoryId: null,
        counts: moved,
        warnings: ['MONTHLY_BUDGETS_DELETED', 'RULE_ACTIONS_REMOVED'],
      });
      expect(deletion.moveReferences).toHaveBeenCalledWith(null);
      expect(deletion.deleteCategories).toHaveBeenCalledOnce();
    });
  });

  describe('the target of a group deletion is checked before any write (D-77)', () => {
    const transport = group(TRANSPORT, 'Transport');
    const fuel = side(FUEL, TRANSPORT, 'Fuel');

    it.each([
      ['a target that is not found', null, 'UNKNOWN_DELETION_TARGET'],
      [
        'a target in the group, on the same side',
        side(FUEL, TRANSPORT, 'Fuel'),
        'DELETION_TARGET_IN_GROUP',
      ],
      [
        'a target on the other side (D-74)',
        side(WAGES, SALARY, 'Wages', true),
        'INCOME_SPENDING_MISMATCH',
      ],
    ])('%s', async (_, target, error) => {
      const deletion = fakeGroupDeletion(
        transport,
        fakeDeletion([fuel], target),
      );
      const service = serviceWith(repositoryWith({ group: deletion }));

      expect(
        await failure(
          service.confirmGroupDeletion(TRANSPORT, {
            targetCategoryId: target?.id ?? GROCERIES,
          }),
        ),
      ).toEqual({ status: 422, error });
      expect(deletion.moveReferences).not.toHaveBeenCalled();
      expect(deletion.deleteCategories).not.toHaveBeenCalled();
      expect(deletion.deleteGroup).not.toHaveBeenCalled();
    });

    it('checks the target of an empty group too', async () => {
      const deletion = fakeGroupDeletion(transport, fakeDeletion([], null));

      expect(
        await failure(
          serviceWith(repositoryWith({ group: deletion })).confirmGroupDeletion(
            TRANSPORT,
            { targetCategoryId: GROCERIES },
          ),
        ),
      ).toEqual({ status: 422, error: 'UNKNOWN_DELETION_TARGET' });
      expect(deletion.deleteGroup).not.toHaveBeenCalled();
    });

    it("answers each category's counts as read under the lock, and the total the writes did", async () => {
      const groceries = side(GROCERIES, FOOD, 'Groceries');
      const read = new Map([
        [FUEL, counts({ transactions: 40, ruleActions: 1 })],
      ]);
      // Another write took one transaction away from Fuel meanwhile.
      const moved = counts({ transactions: 39, ruleActions: 1 });
      const deletion = fakeGroupDeletion(
        transport,
        fakeDeletion([fuel], groceries, moved, read),
      );

      const result = await serviceWith(
        repositoryWith({ group: deletion }),
      ).confirmGroupDeletion(TRANSPORT, { targetCategoryId: GROCERIES });

      expect(result).toEqual({
        groupId: TRANSPORT,
        targetCategoryId: GROCERIES,
        categories: [{ id: FUEL, name: 'Fuel', counts: read.get(FUEL) }],
        counts: moved,
        warnings: [],
      });
      expect(deletion.moveReferences).toHaveBeenCalledWith(GROCERIES);
      expect(deletion.deleteGroup).toHaveBeenCalledOnce();
    });
  });

  describe('a domain error of the repository leaves as an HTTP error', () => {
    it.each([
      [new CategoryMissingError(), 404, 'CATEGORY_NOT_FOUND'],
      [new CategoryBusyError(), 503, 'CATEGORY_BUSY'],
    ])('%s on a category deletion', async (thrown, status, error) => {
      const service = serviceWith(repositoryWith({}, thrown));
      expect(
        await failure(
          service.confirmCategoryDeletion(RESTAURANTS, {
            targetCategoryId: null,
          }),
        ),
      ).toEqual({ status, error });
    });

    it.each([
      [new CategoryGroupMissingError(), 404, 'CATEGORY_GROUP_NOT_FOUND'],
      [new CategoryBusyError(), 503, 'CATEGORY_BUSY'],
    ])('%s on a group deletion', async (thrown, status, error) => {
      const service = serviceWith(repositoryWith({}, thrown));
      expect(
        await failure(
          service.confirmGroupDeletion(TRANSPORT, { targetCategoryId: null }),
        ),
      ).toEqual({ status, error });
    });

    it('CategoryNameTakenError on a rename', async () => {
      const repository = repositoryWith({}, new CategoryNameTakenError());
      repository.findCategory.mockResolvedValue({
        id: RESTAURANTS,
        userId: USER_ID,
        groupId: FOOD,
        name: 'Restaurants',
        nameKey: 'restaurants',
        expenseType: null,
        systemKey: null,
        createdAt: new Date('2026-03-01T10:00:00.000Z'),
        updatedAt: new Date('2026-03-01T10:00:00.000Z'),
      });
      repository.findGroupOf.mockResolvedValue(group(FOOD, 'Food'));

      expect(
        await failure(
          serviceWith(repository).updateCategory(RESTAURANTS, {
            name: 'Groceries',
          }),
        ),
      ).toEqual({ status: 409, error: 'CATEGORY_NAME_TAKEN' });
    });

    it('anything else as it is', async () => {
      const unexpected = new Error('connection lost');
      const service = serviceWith(repositoryWith({}, unexpected));
      await expect(
        service.confirmCategoryDeletion(RESTAURANTS, {
          targetCategoryId: null,
        }),
      ).rejects.toBe(unexpected);
    });
  });
});
