import {
  MissingUserContextError,
  scopeArgs,
  UnscopedOperationError,
} from './user-scope.js';
import { testId } from '../../test/support/ids.js';

const A = testId('user');
const B = testId('other user');

// The Prisma extension's rule (D-48, D-130): every query is scoped to the user
// of the request context, whatever the caller passes.
describe('scopeArgs', () => {
  describe('reads', () => {
    it.each([
      'findUnique',
      'findUniqueOrThrow',
      'findFirst',
      'findFirstOrThrow',
      'findMany',
      'count',
      'aggregate',
      'groupBy',
    ])('%s adds userId to the where', (operation) => {
      expect(scopeArgs('Payee', operation, { where: { id: 'p1' } }, A)).toEqual(
        { where: { id: 'p1', userId: A } },
      );
    });

    it('adds a where when the caller passes no arguments', () => {
      expect(scopeArgs('Payee', 'findMany', undefined, A)).toEqual({
        where: { userId: A },
      });
    });

    it('keeps the other arguments', () => {
      expect(
        scopeArgs(
          'Payee',
          'findMany',
          { where: { name: 'Coop' }, orderBy: { name: 'asc' }, take: 5 },
          A,
        ),
      ).toEqual({
        where: { name: 'Coop', userId: A },
        orderBy: { name: 'asc' },
        take: 5,
      });
    });

    it('overrides a userId passed by the caller, as a value or as a filter', () => {
      expect(
        scopeArgs('Payee', 'findMany', { where: { userId: B } }, A),
      ).toEqual({ where: { userId: A } });
      expect(
        scopeArgs('Payee', 'count', { where: { userId: { in: [A, B] } } }, A),
      ).toEqual({ where: { userId: A } });
    });

    it('leaves OR and NOT of the caller under the userId, which is ANDed', () => {
      expect(
        scopeArgs('Payee', 'findMany', { where: { OR: [{ userId: B }] } }, A),
      ).toEqual({ where: { OR: [{ userId: B }], userId: A } });
    });
  });

  describe('creates', () => {
    it('create sets userId in the data, over the caller one', () => {
      expect(
        scopeArgs('Payee', 'create', { data: { name: 'Coop', userId: B } }, A),
      ).toEqual({ data: { name: 'Coop', userId: A } });
    });

    it.each(['createMany', 'createManyAndReturn'])(
      '%s sets userId on every row',
      (operation) => {
        expect(
          scopeArgs(
            'Payee',
            operation,
            {
              data: [{ name: 'Coop' }, { name: 'Lidl', userId: B }],
              skipDuplicates: true,
            },
            A,
          ),
        ).toEqual({
          data: [
            { name: 'Coop', userId: A },
            { name: 'Lidl', userId: A },
          ],
          skipDuplicates: true,
        });
      },
    );

    it('createMany accepts a single row, as Prisma does', () => {
      expect(
        scopeArgs('Payee', 'createMany', { data: { name: 'Coop' } }, A),
      ).toEqual({ data: [{ name: 'Coop', userId: A }] });
    });
  });

  describe('updates', () => {
    // userId in the data turns the input into Prisma's unchecked form, which
    // takes no nested relation write: a nested connect on a composite relation
    // would otherwise move the row to the owner of the connected row (D-130).
    it.each(['update', 'updateMany', 'updateManyAndReturn'])(
      '%s adds userId to the where and to the data',
      (operation) => {
        expect(
          scopeArgs(
            'Payee',
            operation,
            { where: { id: 'p1' }, data: { name: 'Coop', userId: B } },
            A,
          ),
        ).toEqual({
          where: { id: 'p1', userId: A },
          data: { name: 'Coop', userId: A },
        });
      },
    );

    it('upsert scopes the where and sets userId in both branches', () => {
      expect(
        scopeArgs(
          'Payee',
          'upsert',
          {
            where: { id: 'p1' },
            create: { name: 'Coop' },
            update: { name: 'Coop 2' },
          },
          A,
        ),
      ).toEqual({
        where: { id: 'p1', userId: A },
        create: { name: 'Coop', userId: A },
        update: { name: 'Coop 2', userId: A },
      });
    });

    // Ids never change (D-127): an update may not write one, on User either,
    // where the row would really get a new id.
    it.each([
      ['Payee', 'update', { where: { id: 'p1' }, data: { id: 'p2' } }],
      ['Payee', 'updateMany', { data: { id: 'p2' } }],
      ['Payee', 'updateManyAndReturn', { data: { id: 'p2' } }],
      [
        'Payee',
        'upsert',
        { where: { id: 'p1' }, create: {}, update: { id: 'p2' } },
      ],
      ['User', 'update', { where: { id: A }, data: { id: B } }],
      ['User', 'updateMany', { data: { id: B } }],
    ])('%s.%s refuses an id in the data', (model, operation, args) => {
      expect(() => scopeArgs(model, operation, args, A)).toThrow(
        UnscopedOperationError,
      );
    });
  });

  // The primary key is the one unique index without userId: a write that sets
  // the id of another user's row fails on it before any foreign key, and tells
  // that the row exists. Ids come from the database, so a write may not set one
  // (D-138); the check is in the extension, not in the schema, and raw SQL is
  // not covered.
  describe('ids on a write', () => {
    it.each([
      ['Payee', 'create', { data: { id: B, name: 'Coop' } }],
      ['Payee', 'createMany', { data: [{ name: 'Coop' }, { id: B }] }],
      ['Payee', 'createMany', { data: { id: B, name: 'Coop' } }],
      ['Payee', 'createManyAndReturn', { data: [{ id: B, name: 'Coop' }] }],
      [
        'Payee',
        'upsert',
        { where: { id: B }, create: { id: B, name: 'Coop' }, update: {} },
      ],
      ['Payee', 'create', { data: { id: undefined, name: 'Coop' } }],
    ])('%s.%s refuses an id in the data', (model, operation, args) => {
      expect(() => scopeArgs(model, operation, args, A)).toThrow(
        UnscopedOperationError,
      );
    });

    it('refuses it with skipDuplicates too, which would hide the collision', () => {
      expect(() =>
        scopeArgs(
          'Payee',
          'createMany',
          { data: [{ id: B, name: 'Coop' }], skipDuplicates: true },
          A,
        ),
      ).toThrow(/id/);
    });

    it('still accepts an upsert that finds the row by id and creates without one', () => {
      expect(
        scopeArgs(
          'Payee',
          'upsert',
          { where: { id: B }, create: { name: 'Coop' }, update: {} },
          A,
        ),
      ).toMatchObject({ where: { id: B, userId: A } });
    });
  });

  // userId in the data stops nested writes on the side that holds the foreign
  // key, not on the other: `category.update({ data: { monthlyBudgets: {
  // connect } } })` would rewrite the userId of the connected rows. Every
  // relation field in the data is refused (D-130).
  describe('nested writes', () => {
    it.each([
      [
        'Category',
        'update',
        {
          where: { id: 'c1' },
          data: { monthlyBudgets: { connect: [{ id: 'b1' }] } },
        },
      ],
      [
        'Payee',
        'updateMany',
        { data: { defaultCategory: { connect: { id: 'c1' } } } },
      ],
      [
        'Account',
        'create',
        { data: { name: 'Mine', transactions: { connect: [{ id: 't1' }] } } },
      ],
      [
        'Account',
        'create',
        { data: { name: 'Mine', user: { connect: { id: B } } } },
      ],
      [
        'Rule',
        'createMany',
        { data: [{ position: 1, actions: { create: [] } }] },
      ],
      [
        'Payee',
        'upsert',
        {
          where: { id: 'p1' },
          create: { name: 'Coop' },
          update: { transactions: { set: [] } },
        },
      ],
      [
        'Payee',
        'upsert',
        {
          where: { id: 'p1' },
          create: { name: 'Coop', ruleActions: { create: [] } },
          update: {},
        },
      ],
    ])(
      '%s.%s refuses a relation field in the data',
      (model, operation, args) => {
        expect(() => scopeArgs(model, operation, args, A)).toThrow(
          UnscopedOperationError,
        );
      },
    );
  });

  it('scopes a cursor, which reads its row in a subquery', () => {
    expect(
      scopeArgs('Payee', 'findMany', { cursor: { id: 'p1' }, take: 10 }, A),
    ).toEqual({
      cursor: { id: 'p1', userId: A },
      take: 10,
      where: { userId: A },
    });
  });

  it.each(['findFirst', 'findMany', 'count', 'aggregate'])(
    'refuses a cursor on User.%s, which has no userId to scope it with',
    (op) => {
      expect(() => scopeArgs('User', op, { cursor: { id: A } }, A)).toThrow(
        UnscopedOperationError,
      );
    },
  );

  it('takes an undefined cursor on User as none', () => {
    expect(scopeArgs('User', 'findMany', { cursor: undefined }, A)).toEqual({
      where: { AND: [{ id: A }] },
    });
  });

  describe('deletes', () => {
    it.each(['delete', 'deleteMany'])('%s adds userId to the where', (op) => {
      expect(scopeArgs('Payee', op, { where: { id: 'p1' } }, A)).toEqual({
        where: { id: 'p1', userId: A },
      });
    });

    it('deleteMany with no arguments deletes only the user rows', () => {
      expect(scopeArgs('Payee', 'deleteMany', undefined, A)).toEqual({
        where: { userId: A },
      });
    });
  });

  it('rejects an operation outside the list, so a new one never runs unscoped', () => {
    expect(() => scopeArgs('Payee', 'findRaw', {}, A)).toThrow(
      UnscopedOperationError,
    );
  });

  it.each([undefined, ''])(
    'rejects a query with no user in the context (userId %j)',
    (userId) => {
      expect(() => scopeArgs('Payee', 'findMany', {}, userId)).toThrow(
        MissingUserContextError,
      );
    },
  );

  // User has no userId: its own row is the one whose id is the user (D-48).
  describe('User', () => {
    it.each([
      'findUnique',
      'findFirst',
      'findMany',
      'count',
      'update',
      'updateMany',
    ])('%s is scoped to the user own row', (operation) => {
      expect(scopeArgs('User', operation, { where: { id: B } }, A)).toEqual({
        where: { id: B, AND: [{ id: A }] },
      });
    });

    it('keeps an AND of the caller, as an object or a list', () => {
      expect(
        scopeArgs(
          'User',
          'findMany',
          { where: { AND: { timeZone: 'Europe/Rome' } } },
          A,
        ),
      ).toEqual({ where: { AND: [{ timeZone: 'Europe/Rome' }, { id: A }] } });
      expect(
        scopeArgs(
          'User',
          'findFirst',
          { where: { AND: [{ timeZone: 'UTC' }, { id: B }] } },
          A,
        ),
      ).toEqual({
        where: { AND: [{ timeZone: 'UTC' }, { id: B }, { id: A }] },
      });
    });

    it('leaves the data of an update with only its own fields', () => {
      expect(
        scopeArgs(
          'User',
          'update',
          { where: { id: A }, data: { timeZone: 'UTC' } },
          A,
        ),
      ).toEqual({
        where: { id: A, AND: [{ id: A }] },
        data: { timeZone: 'UTC' },
      });
    });

    it('rejects a nested write in the data of an update', () => {
      expect(() =>
        scopeArgs(
          'User',
          'update',
          { where: { id: A }, data: { accounts: { create: { name: 'X' } } } },
          A,
        ),
      ).toThrow(UnscopedOperationError);
    });

    // Users are created by the seed until authentication; deleting one would
    // cascade to all of their rows, and account deletion comes with
    // authentication (D-48).
    it.each([
      'create',
      'createMany',
      'createManyAndReturn',
      'upsert',
      'delete',
      'deleteMany',
    ])('rejects %s', (operation) => {
      expect(() => scopeArgs('User', operation, {}, A)).toThrow(
        UnscopedOperationError,
      );
    });
  });
});
