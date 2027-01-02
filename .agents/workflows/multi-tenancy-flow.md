---
description: Per-user data isolation (userId, request context, Prisma extension, raw SQL, composite references) — how it works and the tests every model, raw query and route adds.
---

# Multi-tenancy and data isolation

Every row belongs to a user, and no request may read or change another user's data. The decisions: [ADR-0001](../../documents/adr/0001-userid-on-all-models.md) (`userId` on every model), D-18 (applied in Schema v2), D-48 (isolation enforced before authentication), D-111 and D-127 (composite references), D-128 (no user, no query), D-129 (system actions), D-130 (isolation tests and nested writes), D-135 (the fixed user), D-136 (`User`), D-137 (error answers), D-138 (no `id` in a write), D-139 (the account lock). Overview: [architecture § Multi-tenancy](../../documents/architecture/overview.md#multi-tenancy).

## How it works

1. **Every model carries `userId`.** Every unique constraint and index starts with it, a constraint scoped by a parent (an account, a category, a template, a rule) included, except the primary key `id` (rule 10): `@@unique([userId, accountId, bankId])`, not `@@unique([accountId, bankId])`. A name, a hash or a key is never unique across users, and a unique constraint is checked before a foreign key: without `userId`, a write with another user's parent id would answer `P2002` instead of `P2003` when that user has a matching row, and tell that it exists (#158, D-130). Prisma names the compound `userId_accountId_bankId` in a `where`.
2. **Request context** (`src/request-context/`). A middleware of `nestjs-cls` stores the request's user in the context of every request. Until authentication exists it is `FIXED_USER_ID` from the environment ([setup](../../documents/development/setup.md#environment-files)); afterwards a JWT guard sets it (#62, #63), and nothing else changes. If that user is not in the database, the core starts with a warning and creates nothing (D-135).
3. **Prisma extension** (`src/prisma/`). `PrismaService` is the extended client, and the only one the application has: the unscoped client stays inside `PrismaModule` (D-129), and lint refuses an import of `PrismaClient` anywhere but `src/prisma/`, the seed (`src/seed/`) and the tests (`no-restricted-imports` in `backend-core/.oxlintrc.json`; a type import is allowed). Every model query is scoped to the user of the context, by `scopeArgs` in `user-scope.ts`. Repositories therefore **do not** add the filter by hand.

| Operation | `where` | `data` |
| --- | --- | --- |
| `findUnique`, `findUniqueOrThrow`, `findFirst`, `findFirstOrThrow`, `findMany`, `count`, `aggregate`, `groupBy` | `userId` added | — |
| `create` | — | `userId` set; an `id` refused |
| `createMany`, `createManyAndReturn` | — | `userId` set on every row; an `id` refused |
| `update`, `updateMany`, `updateManyAndReturn` | `userId` added | `userId` set; an `id` refused |
| `delete`, `deleteMany` | `userId` added | — |
| `upsert` | `userId` added | `userId` set in `create` and in `update`; an `id` in either refused |
| any other operation | refused | refused |

   The context always wins over a `userId` passed by the caller. Ids come from the database and never change (D-127, D-138): a write that sets an `id` (`create`, `createMany`, `createManyAndReturn`, the create branch of an `upsert`, an update) is refused (`UnscopedOperationError`). `findUnique` with `userId` next to the id returns `null` for another user's id, and `update` or `delete` of another user's id fail with `P2025`, which the exception filter answers with `404`.

```typescript
// The extension scopes this to the current user.
const accounts = await this.prisma.account.findMany();

// Redundant: duplicates the extension and drifts from it.
const userId = this.cls.get('userId');
const scoped = await this.prisma.account.findMany({ where: { userId } });
```

4. **No user, no query (D-128).** A query with no user in the context throws `MissingUserContextError` before it reaches the database, a raw one (`$queryRaw`, `$executeRaw`) included. Every HTTP request has the fixed user, so an empty context means code outside a request that forgot to open one.
5. **System actions (D-129).** Inside the application, an action that runs outside a request, such as the bootstrap of a new user's categories, opens a context for the user it writes for and goes through the extension. **Await inside the callback:** a `PrismaPromise` starts at its `await`, so a promise returned unawaited runs after the context has closed, and throws.

```typescript
// Right: the query runs inside the context.
await this.cls.runWith({ userId }, async () => await this.bootstrapCategories());

// Wrong: the promise starts after runWith returns, with no user.
await this.cls.runWith({ userId }, () => this.prisma.category.count());
```

   Never keep a query's promise to await it later, in another request or a job: it runs as the user of the context where it is awaited.

   The seed (#90, D-131) stays outside the extension: a script with its own Prisma Client that writes `userId` explicitly on every row, kept to that user by the composite foreign keys.

6. **`User` (D-136).** `User` has no `userId`. Through the extension, reads and updates reach only the row of the user in the context (an `AND` passed by the caller is kept, not replaced), a `cursor` is refused, an update may not write a relation or the `id`, and `create`, `createMany`, `upsert`, `delete` and `deleteMany` are refused: the seed creates users, and deleting an account, which cascades to all of its rows, comes with authentication.
7. **Raw SQL is the exception.** The model scope does not reach `$queryRaw` or `$executeRaw`: the extension only refuses them when the context has no user (rule 4), and passes them unchanged otherwise. Every raw query reads the user from the context and filters explicitly ([database-delegation-flow.md](database-delegation-flow.md)). Write it as a template, which binds its values: `$queryRawUnsafe` and `$executeRawUnsafe` take a string that a value can end up concatenated into, and `PrismaService` refuses them (`UnscopedOperationError`, D-130). Nothing refuses the ways around the template, so a value never goes into `Prisma.raw(…)`, into a hand-built `Prisma.sql([…])`, or into the separator, prefix or suffix of `Prisma.join`: all of them reach the query as text.

```typescript
const userId = this.cls.get('userId');
const rows = await this.prisma.$queryRaw<Row[]>`
  SELECT "id", "name" FROM "Account" WHERE "userId" = ${userId}::uuid
`;
```

   **The account lock** (D-139) is such a raw query: a write that reads the balance of an account, or the dates of its transactions, before writing one locks the account row first, inside its database transaction, and filters it on the user like any raw query. Every flow that writes transactions on an account takes it through `AccountLock`, exported by the accounts module (`run(ids, work)`, all the accounts in one query in order of id, [architecture § Backend core modules](../../documents/architecture/overview.md#backend-core-modules), D-144). Another user's account is then neither found nor waited for, and answers like one that does not exist; with several, one missing makes the write fail:

```typescript
await this.prisma.$transaction(async (tx) => {
  await tx.$queryRaw(setLockTimeout()); // a bounded wait: 503 past it
  const rows = await tx.$queryRaw<{ id: string; closedAt: Date | null }[]>`
    SELECT "id", "closedAt" FROM "Account"
    WHERE "id" = ANY(${accountIds}::uuid[]) AND "userId" = ${userId}::uuid
    ORDER BY "id"
    FOR UPDATE`;
  if (rows.length !== accountIds.length) throw new AccountMissingError();
  // read the balances, check the rules, write: through tx, under the lock
}, ROW_LOCK_TRANSACTION_OPTIONS);
```

8. **References carry the owner (D-111).** The extension scopes rows, not the ids a write carries: without more, user A could save a transaction with user B's `categoryId`, and B could then no longer delete that category. Every foreign key between models is therefore composite, `(userId, xId) → X(userId, id)`, with `@@unique([userId, id])` on the referenced model ([data model § Conventions](../../documents/domain/data-model.md#conventions)). The database rejects a reference to another user's row from any path: the Prisma Client, raw SQL, the seed, bulk endpoints.

```prisma
model Transaction {
  userId     String    @db.Uuid
  categoryId String?   @db.Uuid
  category   Category? @relation(fields: [userId, categoryId], references: [userId, id], onDelete: Restrict, onUpdate: Restrict)
}

model Category {
  id     String @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  userId String @db.Uuid
  @@unique([userId, id])
}
```

   A reference to another user's row fails exactly like a reference to a row that does not exist (`P2003`, or `P2010` with `23503` from raw SQL), and so does deleting a row that is still referenced (`P2003`, or `P2010` with `23001` from raw SQL, the SQLSTATE of a `RESTRICT` key from PostgreSQL 18 on). The exception filter answers all of them with `409`, `error: DB_FOREIGN_KEY` and a generic message that names no constraint or field, so the answer reveals nothing about other users' rows (D-137). It is a safety net: a module checks the references of a write first, with a `findUnique` through the extension, and answers `422` naming the field (D-143). The database answers the same with or without that check, because every unique constraint starts with `userId` (rule 1): `monthlyBudget.create` with another user's `categoryId` fails on the foreign key whether or not that user has budgeted the month, and never with `P2002` (#158).

   An unexpected error is a `500` with a generic message, `Internal server error`: the original can name tables, constraints or SQL (D-137), and the values of a row, so the log has its type and its stack without the message (D-171).

9. **Write references as scalars, and related rows on their own (D-130).** The composite key changes how a reference is written and cleared (spike of #89, D-127; spike of #108):

   - **Write the ids as scalars**, `{ categoryId }`, never with a nested `connect`, `create`, `connectOrCreate` or `upsert`. A nested `connect` on a composite relation writes `userId` from the connected row: through an update, `payee.update({ where: { id }, data: { defaultCategory: { connect: { id: <B's category> } } } })` would move A's payee to B with no error. **The composite foreign keys do not catch it** when the row has no other composite reference, and the other side of a relation is no safer: `category.update({ where: { id }, data: { monthlyBudgets: { connect: [{ id: <B's budget> }] } } })` rewrites the `userId` of B's budget. The extension refuses every relation field in the `data` of a create, an update or an upsert, on either side of the relation (`UnscopedOperationError`).
   - **Write related rows on their own**, in one `$transaction`: a rule, then its conditions and actions with the rule's id; never nested in the parent's `data`.
   - **Clear a reference with `xId: null`**, never with `disconnect: true`.
   - **No `onDelete: SetNull`** on a composite key: it sets `userId` to `null` too and the deletion fails. A reference cleared when its target is deleted restricts the deletion, and the flow clears it and deletes in one database transaction:

```typescript
await this.prisma.$transaction([
  this.prisma.account.updateMany({
    where: { defaultImportTemplateId: templateId },
    data: { defaultImportTemplateId: null },
  }),
  this.prisma.importTemplate.delete({ where: { id: templateId } }),
]);
```

10. **No DTO takes an `id` in the body.** Ids are generated by the database. The primary key is the one unique index without `userId` (rule 1): a create with the id of another user's row would fail on it (`P2002`, `409`), or be skipped by `createMany` with `skipDuplicates`, and tell that the id exists. The extension refuses an `id` in the data of every write (D-138), so such a request is a `500`, the same for an id that exists and for a free one: a module that sends one has a bug, and no DTO should take it. The extension is the only guard: the schema does not enforce it, and **raw SQL is not covered**, so a raw `INSERT` that sets an `id` can still collide; a raw query never sets one.

Every `userId` is a foreign key to the `User` table ([data model](../../documents/domain/data-model.md#user), D-58).

## Tests

The isolation tests (D-130):

- **Every model** — `test/user-isolation.e2e-spec.ts`, against the test database. It takes the models from `Prisma.ModelName` and, with user A in the context, checks that reads (by id, first, many, `count`, `aggregate`, `groupBy`), updates, upserts, deletes, `create` and `createMany` neither see nor touch user B's rows, and that a `cursor` on another user's row answers as one on a row that does not exist. A model added to the schema needs only a builder in `test/support/rows.ts`: the map is checked with `satisfies` (`tsc` fails without it) and against `Prisma.ModelName`, so no model escapes the test.
- **Every reference** — `test/foreign-keys.e2e-spec.ts`: for each composite foreign key of `test/support/references.ts`, a write through `PrismaService` with the id of another user's row is rejected (`P2003` on that constraint), and the same write with the user's own row is accepted.
- **Every unique constraint scoped by a parent** — `test/unique-scope.e2e-spec.ts`: for each, a write of the fixed user that references another user's parent answers `409 DB_FOREIGN_KEY` both when that user has a row that would collide and when not (DM-7), and a duplicate of the same user answers `409 DB_CONFLICT` naming the fields. `test/data-model.e2e-spec.ts` checks that every unique index of the database starts with `userId`, so a new constraint without it fails there; one scoped by a parent is also added by hand to `SCOPED_UNIQUES` in `unique-scope.e2e-spec.ts`, which nothing checks for completeness. The primary key is the exception, covered by the extension: `user-isolation.e2e-spec.ts` and `unique-scope.e2e-spec.ts` check that a write that sets an `id` is refused, the same for the id of another user's row and for a free one (D-138).
- **Every raw query** — its own test: with two users in the database, the query returns or changes only the rows of the user in the context.
- **Every route with an `:id`** — answers `404`, never `403`, to another user's id: one end-to-end test per route, written by each module from step 3.

## After the MVP

Authentication, roles and the demo sandbox (#62–#65) plug into the same context. Open questions about roles and guests are in [open-questions.md](../../documents/product/open-questions.md).
