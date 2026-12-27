import { Prisma } from '@prisma/client';

/** The arguments of a model query, as the Prisma extension receives them. */
type QueryArgs = Record<string, unknown>;

/** A query reached the extension with no user in the request context (D-128). */
export class MissingUserContextError extends Error {
  constructor(model: string, operation: string) {
    super(
      `No user in the request context for ${model}.${operation}: open one with cls.runWith({ userId }, async () => await …)`,
    );
    this.name = 'MissingUserContextError';
  }
}

/** A query the extension cannot scope to the user, refused before the database (D-130). */
export class UnscopedOperationError extends Error {
  constructor(model: string, operation: string, reason: string) {
    super(`${model}.${operation} is not allowed: ${reason}`);
    this.name = 'UnscopedOperationError';
  }
}

/** The operations named one by one below, which Prisma knows as such. */
const UPSERT = 'upsert' satisfies Prisma.PrismaAction;
const CREATE = 'create' satisfies Prisma.PrismaAction;

/** Operations that only read: the user goes in the `where`. */
const READS = new Set<string>([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'count',
  'aggregate',
  'groupBy',
] satisfies Prisma.PrismaAction[]);

/** Operations that change existing rows: the user goes in the `where` and in the `data`. */
const UPDATES = new Set<string>([
  'update',
  'updateMany',
  'updateManyAndReturn',
] satisfies Prisma.PrismaAction[]);

/** Operations that delete rows: the user goes in the `where`. */
const DELETES = new Set<string>([
  'delete',
  'deleteMany',
] satisfies Prisma.PrismaAction[]);

/** Operations that insert several rows: the user goes in each row. */
const CREATE_MANY = new Set<string>([
  'createMany',
  'createManyAndReturn',
] satisfies Prisma.PrismaAction[]);

/**
 * The relation fields of each model, by model name. A query may not write
 * through any of them: see `refuseNestedWrites`.
 */
const RELATIONS = new Map(
  Prisma.dmmf.datamodel.models.map((model) => [
    model.name,
    new Set(
      model.fields
        .filter((field) => field.kind === 'object')
        .map((field) => field.name),
    ),
  ]),
);

const asArgs = (value: unknown): QueryArgs =>
  typeof value === 'object' && value !== null ? (value as QueryArgs) : {};

const asList = (value: unknown): unknown[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];

/**
 * Throws if the data of a write names a relation of `model`. Nested writes run
 * inside Prisma, below the extension: `userId` in the data stops them only on
 * the side that holds the foreign key, while `category.update({ data: {
 * monthlyBudgets: { connect } } })` would still rewrite the `userId` of the
 * connected rows (review of #108).
 */
function refuseNestedWrites(
  model: string,
  operation: string,
  rows: unknown[],
): void {
  const relations = RELATIONS.get(model);
  for (const row of rows) {
    const relation = Object.keys(asArgs(row)).find((key) =>
      relations?.has(key),
    );
    if (relation) {
      throw new UnscopedOperationError(
        model,
        operation,
        `nested write to ${relation}: write related rows on their own`,
      );
    }
  }
}

/**
 * Throws if an update, or the update branch of an upsert, writes an `id`. Ids
 * never change (D-127): on `User` the row would get a new id, and a module
 * that forgot the rule would find out from a foreign key error, if at all.
 */
function refuseIdChange(
  model: string,
  operation: string,
  args: QueryArgs,
): void {
  const data = UPDATES.has(operation)
    ? args.data
    : operation === UPSERT
      ? args.update
      : undefined;
  if (data !== undefined && 'id' in asArgs(data)) {
    throw new UnscopedOperationError(model, operation, 'ids never change');
  }
}

/**
 * Throws if a create, `createMany`, `createManyAndReturn` or the create branch
 * of an upsert sets an `id`. The primary key is the one unique index without
 * `userId`: a write that sets the id of another user's row fails on it before
 * any foreign key, and `createMany` with `skipDuplicates` skips it silently, so
 * either way the answer tells whether that row exists. Ids come from the
 * database, so a write never sets one (D-138). Only the extension covers this:
 * the schema does not, and raw SQL does not go through it.
 */
function refuseIdOnCreate(
  model: string,
  operation: string,
  input: QueryArgs,
): void {
  const rows =
    operation === UPSERT
      ? [input.create]
      : operation === CREATE || CREATE_MANY.has(operation)
        ? asList(input.data)
        : [];
  if (rows.some((row) => 'id' in asArgs(row))) {
    throw new UnscopedOperationError(
      model,
      operation,
      'ids come from the database, a write never sets one',
    );
  }
}

/**
 * The arguments of a model query, scoped to `userId`, the user of the request
 * context (D-48). The extension of `PrismaService` applies it to every model
 * query, so repositories never filter by user by hand.
 *
 * - Reads and deletes get `userId` in the `where`; updates get it in the
 *   `where` and in the `data`; creates get it in every row; upserts in the
 *   `where` and in both branches. The context always wins over a `userId`
 *   passed by the caller.
 * - A relation field in the data of a create, an update or an upsert is
 *   refused: nested writes do not reach the extension, and a nested `connect`
 *   on a composite relation writes `userId`, so from either side it could move
 *   a row to another user, which the composite foreign keys do not catch
 *   (D-130).
 * - An `id` in the data of an update, or of the update branch of an upsert, is
 *   refused: ids never change (D-127). So is an `id` in the data of a create,
 *   of `createMany`, `createManyAndReturn` or of the create branch of an
 *   upsert: a collision with another user's id would answer differently from a
 *   free one (D-138).
 * - A `cursor` gets `userId` too: Prisma reads the cursor's row in a subquery.
 * - `User` has no `userId`: its reads and updates are limited to the row whose
 *   id is the user, and it is never created, upserted or deleted through the
 *   application (D-48). A `cursor` on it is refused: with no `userId` to scope
 *   it, a count from another user's id would tell whether that user exists.
 * - Any other operation, and a query with no user, throw before the database
 *   (D-128, D-130).
 *
 * Raw SQL (`$queryRaw`, `$executeRaw`) does not reach this function: each raw
 * query filters on the user itself.
 */
export function scopeArgs(
  model: string,
  operation: string,
  args: unknown,
  userId: string | undefined,
): QueryArgs {
  if (!userId) throw new MissingUserContextError(model, operation);
  const input = asArgs(args);
  refuseNestedWrites(
    model,
    operation,
    operation === UPSERT ? [input.create, input.update] : asList(input.data),
  );
  refuseIdChange(model, operation, input);
  refuseIdOnCreate(model, operation, input);
  return model === Prisma.ModelName.User
    ? scopeUserArgs(operation, input, userId)
    : scopeOwnedArgs(model, operation, input, userId);
}

function scopeOwnedArgs(
  model: string,
  operation: string,
  args: QueryArgs,
  userId: string,
): QueryArgs {
  const where = { ...asArgs(args.where), userId };
  if (READS.has(operation)) {
    return args.cursor === undefined
      ? { ...args, where }
      : { ...args, where, cursor: { ...asArgs(args.cursor), userId } };
  }
  if (DELETES.has(operation)) {
    return { ...args, where };
  }
  if (UPDATES.has(operation)) {
    return { ...args, where, data: { ...asArgs(args.data), userId } };
  }
  if (operation === CREATE) {
    return { ...args, data: { ...asArgs(args.data), userId } };
  }
  if (CREATE_MANY.has(operation)) {
    const data = asList(args.data).map((row) => ({ ...asArgs(row), userId }));
    return { ...args, data };
  }
  if (operation === UPSERT) {
    return {
      ...args,
      where,
      create: { ...asArgs(args.create), userId },
      update: { ...asArgs(args.update), userId },
    };
  }
  throw new UnscopedOperationError(
    model,
    operation,
    'the user scope does not cover this operation',
  );
}

function scopeUserArgs(
  operation: string,
  args: QueryArgs,
  userId: string,
): QueryArgs {
  if (!READS.has(operation) && !UPDATES.has(operation)) {
    throw new UnscopedOperationError(
      Prisma.ModelName.User,
      operation,
      'users are created by the seed and deleted with authentication',
    );
  }
  if (args.cursor !== undefined) {
    throw new UnscopedOperationError(
      Prisma.ModelName.User,
      operation,
      'a cursor on User cannot be scoped, and the user reaches one row at most',
    );
  }
  const where = asArgs(args.where);
  return {
    ...args,
    where: { ...where, AND: [...asList(where.AND), { id: userId }] },
  };
}
