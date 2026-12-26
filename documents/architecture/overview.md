# Architecture overview

How the services fit together, where each responsibility lives, and the rules that hold across modules. Where v1 (the code at `v1.0.0`) differs from what the v2 design decided, both are stated.

## Services and boundaries

```mermaid
graph TD
    Client([Client: Angular, or Swagger / curl]) -- REST --> Core[backend-core: NestJS]
    Core -- Prisma ORM --> DB[(PostgreSQL)]
    Core -- "ScienceClient (REST)" --> Science[backend-science: FastAPI]
```

- **`backend-core`** (NestJS, TypeScript, Prisma, PostgreSQL) owns the whole transactional domain: accounts, transactions, categories, budgets, goals, analytics queries and, in v2, payees, rules, import templates, parsing, mapping, deduplication and the import preview ([ADR-0004](../adr/0004-stateless-import-staging.md)).
- **`backend-science`** (Python, FastAPI, pandas) only computes: forecasts, goal projections and, later, machine-learning suggestions. It is optional: when it is down, the core keeps working and only the computed extras are missing ([ADR-0005](../adr/0005-python-science-service-rest.md)).
- **Transport:** REST over HTTP, behind a `ScienceClient` interface in the core with timeouts, retries and a circuit breaker; NATS behind the same interface once a truly asynchronous job exists (D-21). The contract is in [science-contract.md](science-contract.md).
- **`client-preview`** (Angular) is part of the MVP, built screen by screen once each API is closed and tested (D-34).

**v1 difference:** the v1 import sent raw rows to Python (`POST /process`) for date and amount parsing and static categorisation; its only caller was retired with the v1 modules (#148), then the endpoint itself (#190), and in v2 that work belongs to the core. The HTTP proxy (`ScienceService`) keeps the forecast and goal projection calls, with bounded timeouts, retries and HTTP errors since #85; `ScienceClient` replaces it in #96.

## Local deployment

`docker compose` (file `docker-compose.yaml`, variables from `.env.compose`) starts three containers on the `fn-network` network:

| Container | Service | Port | Notes |
| --- | --- | --- | --- |
| `fn-postgres` | PostgreSQL 19 | `${POSTGRES_PORT}` (5432) | Data in the `postgres_data` volume, mounted at `/var/lib/postgresql` |
| `fn-core` | backend-core | `${SERVER_PORT}` (3000) | Swagger at `/docs`; on start it runs `prisma generate`, `prisma db push` and `nest start --watch` on the mounted `src/` (D-126); it seeds nothing: `pnpm run docker:seed` does ([seed.md](../development/seed.md)) |
| `fn-science` | backend-science | `${SCIENCE_PORT}` (8000) | FastAPI docs at `/docs` |

How to run it: [development/setup.md](../development/setup.md).

## Backend core modules

Business logic lives in `backend-core/src/modules/`, one NestJS module per area, with the repository pattern (controllers → services → repositories → Prisma). Cross-cutting pieces (decorators, filters, environment validation) live in `src/common/`.

- **Today:** `science` (HTTP proxy to Python), `accounts`, the first domain module of v2 (#91, [balances flow](../flows/balances.md#api)), `categories`, category groups and categories (#92, [categories flow](../flows/categories.md#api)), `transactions`, transactions and transfers (#74, [balances flow](../flows/balances.md#api), [transfers flow](../flows/transfers.md#api)), and `payees` and `rules` (#79, [rules and payees flow](../flows/rules-payees.md#api)). The v1 domain modules (`transactions`, `assets`, `categories`, `goals`, `analytics`) and the v1 seed were retired before Schema v2 instead of being adapted to it (#148, D-125, refines D-37); v1 stays readable at the tag [`v1.0.0`](https://github.com/fabogit/finances-dashboard/tree/v1.0.0). Steps 3 to 11 rebuild them on the pattern below.
- **v2 adds:** import templates and the import preview, monthly budgets, and the `ScienceClient` interface. The MVP scope by area is in [product/vision.md](../product/vision.md#mvp-scope); the order of the work is in [product/roadmap.md](../product/roadmap.md).

### The pattern of a domain module

`accounts` sets it; the modules after it follow it (#91):

```
src/modules/accounts/
  accounts.module.ts
  accounts.controller.ts        routes, schemas, Swagger; no decision
  accounts.service.ts           the rules of the flow, database transactions, HTTP errors
  accounts.repository.ts        the scoped Prisma client and the raw SQL; no rule, no HTTP error
  account.mapper.ts             row → response (a DATE becomes YYYY-MM-DD)
  accounts.errors.ts            domain errors of the repository, HTTP exceptions with their code
  api-account-errors.decorator.ts  the error codes in Swagger, by route (`apiErrorsOf`)
  dto/                          the Zod schemas (Validation and DTOs below)
```

- **Layers.** Only the repository talks to Prisma, apart from `AccountLock` and `pairWriterOn`, the two pieces that modules share (below). Raw SQL lives only in the repository, in `AccountLock`, in `payee-lock.ts` and in `rule-lock.ts`, filtered on the user it reads from the request context ([Multi-tenancy](#multi-tenancy)). The repository throws domain errors (`AccountNameTakenError`), never HTTP ones; the service turns them, and its own rule violations, into HTTP exceptions. The controller decides nothing.
- **Dependencies between modules** go through a module's exports, by injection: the transactions module imports the accounts module for `AccountLock`. One goes the other way, as a file: closing an account writes its closing transfer with `writeTransferPair` from `src/modules/transactions/transfer-pair.ts`, plain functions with no Nest provider, on the same `pairWriterOn(tx, userId)` the transactions module writes with, so that a row is mapped in one place. It is the one file of the transactions module that the accounts module imports, and it re-exports what the closing transfer needs (the schema of the pair, its errors); from the accounts module it imports only two types, `AccountState` and `ScopedTransaction` (#134). `[TECHNICAL DEBT]` The two modules now depend on each other at the file level, not in the injector: should `transfer-pair.ts` import a service, a repository or a provider of the accounts module, the cycle would become real. If more of the transactions module is needed, the pair moves to a module of its own that both import.
- **Responses** are built by a mapper, field by field: a `DATE` column becomes `YYYY-MM-DD` there, since a Zod transform in a response schema cannot be documented by Swagger.
- **Calendar dates** stay `YYYY-MM-DD` strings in the code (they compare in calendar order) and become a `Date` only at the database, through `src/common/calendar-date.ts`. "Today" is `todayInTimeZone(user.timeZone, clock.now())`, with `Clock` from `src/common/clock.ts`, which a test fixes with `overrideProvider(Clock)` (D-30).
- **A unique conflict** the user can cause (a name already taken) is caught by the repository, recognised with `isUniqueConflict` from `src/common/prisma-errors.ts` (which reads the fields as the exception filter does), and answered `409` with a code of the module; the generic `DB_CONFLICT` of the filter names internal columns.
- **The account lock** (D-139). A write that reads the balance of an account, or the dates of its transactions, before writing one runs in a database transaction that first locks the account row. `AccountLock` (`src/modules/accounts/account-lock.ts`), exported by the accounts module, is the one entry to it: `run(ids, (tx, accounts) => …)` locks the accounts with `SELECT … FROM "Account" WHERE "id" = ANY(…) AND "userId" = … ORDER BY "id" FOR UPDATE` and hands `work` the transaction and the state of each account under the lock (on budget, closed, its starting balance), in the order asked; a missing account is an `AccountMissingError`, which the caller answers `404` for the id of its path or `422` for a reference in its body. Confirming a balance and editing the starting balance take it (`AccountsRepository.withLockedAccount`, built on it), and so does every write of the transactions module, which locks the accounts of the rows it touches and reads them again under the lock (#74, D-144), and so do closing, reopening and both deletions of an account, a forced deletion with the accounts of the other sides of its transfers, read again under the lock (#134, D-147); the import (#93) will. Without it, two such writes read the same state and both write ([balances § Concurrent writes](../flows/balances.md#concurrent-writes)). A write on several accounts, such as a transfer, takes them all in that one query, in order of id, so two writes on the same accounts in different orders cannot deadlock. Its tests are deterministic: the test holds the lock with `holdRowLock`, sees the requests wait with `lockWaiters` (`test/support/locks.ts`, from `pg_stat_activity`), then releases it (`test/accounts-concurrency.e2e-spec.ts`, `test/transactions-concurrency.e2e-spec.ts`, `test/accounts-lifecycle-concurrency.e2e-spec.ts`).
- **The category lock** (D-141). Confirming the deletion of a category or a group locks, before it moves anything, the group in `FOR UPDATE`, then the categories it deletes in `FOR UPDATE` and the target in `FOR KEY SHARE` (`CategoriesRepository.withCategoryDeletion`, `withGroupDeletion`), all in one order of id across the two modes, one statement per run of rows in the same mode, so that two deletions that take each other's category as target cannot deadlock. Against another write that takes the same rows in the other order (a move of the target into the group being deleted) the database breaks the cycle, and the side it aborts answers `503 CATEGORY_BUSY`, the move included (`CategoriesRepository.updateCategory`). A write that points to a category needs nothing: its foreign key takes `FOR KEY SHARE` on the category, which waits for the deletion. `FOR KEY SHARE` on the target leaves free the writes that keep its key, such as a transaction on it. Its tests: `test/categories-concurrency.e2e-spec.ts` ([categories § Concurrent writes](../flows/categories.md#concurrent-writes)).
- **The payee lock** (D-159). Confirming the merge or the deletion of a payee locks its categories, the payee, the target and its transactions before it writes (`PayeesRepository.withRemoval`; its raw SQL is in `payee-lock.ts`). Its tests: `test/payees-concurrency.e2e-spec.ts` ([rules and payees § Concurrent writes](../flows/rules-payees.md#concurrent-writes)).
- **The list of rules** (D-159). Every write of a rule, and the merge or the deletion of a payee, first locks the user's list of rules, on the row of the user (`lockRuleList` in `src/modules/rules/rule-lock.ts`). Its tests: `test/rules-concurrency.e2e-spec.ts`.
- **The engine of the rules** (D-161), `src/modules/rules/engine/`: pure functions with no database, `compileRules` once per request and `evaluateRules` on each transaction, for the three places where rules run: a transaction created by hand, the existing transactions, and the import preview (#191). Node runs one piece of JavaScript at a time, and a regular expression written to be slow takes over 10 ms on a text: whoever evaluates texts of the bank uses `evaluateRulesPausing` with the pause of `yielding()`, so that the other requests run between two expressions. `src/modules/rules/regular-expression.ts` is the only file that imports `re2js`.
- **The order of the locks** (D-159), for a write that takes more than one kind: accounts, the user's list of rules, categories, payees, then the transactions or the rules it changes, each kind in order of id. The confirmation of an import (#193), which writes all of them, follows it. A write that takes them in another order can deadlock with one that does not: payees before categories did, against the deletion of a category.
- **A bounded lock wait** (D-139, D-140), the pattern of every row lock: the category lock of #92 (`CATEGORY_BUSY`) and the payee lock (`PAYEE_BUSY`) follow it. From `src/common/row-lock.ts`, the transaction runs with `ROW_LOCK_TRANSACTION_OPTIONS` (explicit `maxWait` and `timeout`) and first runs `setLockTimeout()`, `SET LOCAL lock_timeout` to `ROW_LOCK_TIMEOUT_MS`, before the `FOR UPDATE`: without it, a write waits for the lock as long as the holder keeps it, since the timeout of Prisma's transaction does not interrupt a query that waits. The repository turns what `isRowLockBusy` recognises (`55P03`, `P2028` for a transaction that could not start or finish in time, or `40P01` and `P2034` for a transaction the database aborted to break a deadlock, rolled back like the others, so retrying is safe) into an error of its domain (`AccountBusyError`); the service answers a `ResourceBusyException` (`src/common/resource-busy.ts`, a `503`) with the code of the module (`ACCOUNT_BUSY`, `CATEGORY_BUSY`, `PAYEE_BUSY`), and the global `RetryAfterInterceptor` adds `Retry-After` (`BUSY_RETRY_AFTER_SECONDS`). Its test holds the lock past the limit and gets the `503` while still holding it.

**Error statuses** (D-140). The `error` field carries a stable code of the module (`ACCOUNT_NOT_FOUND`), passed through the exception filter unchanged. Every code is defined once, in `src/common/api-error-codes.ts`, an object for each area, and the codes of the warnings of a `200` in `src/common/warning-codes.ts`; a unit test refuses two areas with the same code (D-164). An exception that carries a code is built by the functions of `src/common/api-exceptions.ts` (`notFound('Account not found', AccountErrorCode.ACCOUNT_NOT_FOUND)`), whose parameter is typed with those codes: a code written by hand does not compile when it is wrong, and lint refuses an import of the matching classes of Nest, apart from a type import and from four files: `api-exceptions.ts`, which builds them, and the three that extend one or test it with `instanceof` (`no-restricted-imports` in `backend-core/.oxlintrc.json`). `[TECHNICAL DEBT]` `HttpException` itself stays importable, because the filter needs it, so a code passed to it by hand is not caught. The statuses:

| Status | When |
| --- | --- |
| `400` | The request has the wrong shape: a failed validation, the message prefixed by the path of the field when one fails. Also a field that may never be written, such as `isOnBudget` (D-64). |
| `404` | The resource of the path does not exist, or belongs to another user: the same answer (D-48). |
| `409` | The state of the resource of the path, or a uniqueness, refuses the request whatever its values: a closed account, a name already taken. |
| `411`, `413` | Only on an upload: the request does not declare its size, or it is over the limit (`UPLOAD_LENGTH_REQUIRED`, `UPLOAD_TOO_LARGE`, D-160). A JSON body over the limit of its parser is a `413` too, on any route, with the code `Payload Too Large`. |
| `422` | A value of the body does not fit the data it relates to: a date before the starting balance or after a transaction (D-65), a difference past an amount, a reference in the body that does not exist. The message names the field. |
| `503` | The resource is busy, retry: another write held its lock past the lock timeout, or the database aborted this write to break a deadlock (D-141); nothing was written. With `Retry-After`, in seconds; the same request can be sent again (`ACCOUNT_BUSY`, `CATEGORY_BUSY`, `PAYEE_BUSY`). |

A uniqueness is always a `409`, as for the database's own `DB_CONFLICT`. Otherwise the test between the two: if another value of the same field could succeed, it is a `422`; if no value could while the resource stays as it is, a `409`. A transaction dated before the starting balance (BAL-6) is therefore a `422`, a transaction on a closed account (BAL-9) a `409`. `null` counts as a value: a category or a payee that the kind of a transaction does not allow is a `422` (`CATEGORY_NOT_ALLOWED`, `PAYEE_NOT_ALLOWED`), even where no category or payee would do, because clearing the field is accepted.

**Two errors come before any route** (D-156), on every path, static files and `/docs` included, before the body is read (only a path that cannot be decoded, such as `/%FF`, gets its `400` earlier, from the router). They are middleware of `configureApp` (`app-setup.ts`), in the order they are written there:

- `403 CROSS_SITE_REQUEST`: a write (any method but `GET`, `HEAD` and `OPTIONS`) that a browser says comes from the page of another site. The check is NestJS's own, [`enableCsrfProtection()`](https://docs.nestjs.com/security/csrf): it reads `Sec-Fetch-Site`, or compares `Origin` with `Host` when the browser does not send it, and trusts the origin of `CORS_ORIGIN`. A request with neither header is not a page, and passes. Nest answers it as a plain `Forbidden`; an error middleware registered right after it gives it the code. It follows that a `GET` never changes data: nothing checks where it comes from.
- `403 HOST_NOT_ALLOWED`: a `Host` that is neither this machine nor in `ALLOWED_HOSTS` (`src/common/allowed-hosts.ts`), whatever the method.

Both answer before CORS adds its headers, so a page of another origin sees a network error, not the code. How to configure them: [setup § Environment files](../development/setup.md#environment-files).

**A file upload** (D-160). A route that takes a file has `@FileUpload('file')` (`src/common/upload/file-upload.decorator.ts`) and reads it with `@UploadedFile()`, as an `UploadedFileData`. The decorator brings the limit of `UPLOAD_MAX_BYTES`, the `411`, `413` and `400` with their Swagger, and the closing of a refused connection ([ADR-0011 § Amendments](../adr/0011-native-http-adapter.md#amendments)). It runs after the checks above and after the guards. The other fields of the form are texts of at most 64 KiB each. The route always gets one file; an empty one, of 0 bytes, passes, and refusing it is up to the route, as is checking what is in it. The name of the file is text of the user.

**A reference in the body** (D-143, refines D-137 and D-140). A module checks every id of the body with a scoped read before it writes, and answers `422` naming the field, the same for a row that does not exist and for one of another user. Its code is `UNKNOWN_<field>` in every module (`UNKNOWN_GROUP`, `UNKNOWN_DELETION_TARGET`), distinct from `<RESOURCE>_NOT_FOUND` (`CATEGORY_NOT_FOUND`), which stays the `404` of the id in the path. The exception filter's `409 DB_FOREIGN_KEY` (D-137) stays the fallback, for a write that lost a race after the check or a path with no check, and reveals nothing either.

## Consistency and precision

- **Atomic writes.** Operations that touch several rows (a transfer pair, a confirmed import) run in one Prisma transaction.
- **Derived balances.** In v2 no balance is stored or updated by deltas: balances, history and goal progress are computed from transactions ([ADR-0003](../adr/0003-derived-balances.md)). v1 still keeps `Asset.balance` and `AssetHistory` updated by deltas.
- **Money in cents.** Every amount is an integer number of cents (`Int`), as in Actual Budget: in the database, the core, the API and the computation service; the client turns it into euros for display, in one place (D-59, [ADR-0009](../adr/0009-money-in-integer-cents.md), [data model § Conventions](../domain/data-model.md#conventions)). Integer sums are exact; aggregations happen in the database. Responses let out only the fields of their schema ([below](#validation-and-dtos)). **v1 difference** (code retired in #148, readable at `v1.0.0`): money was `Prisma.Decimal`, parsed by `@ParseDecimal()` and serialised by `@SerializeDecimal()`, and distribution and monthly trends loaded every row and summed with `toNumber()` in memory (rebuilt by #95).
- **Dates.** Transactions carry a calendar date (`DATE`) and an optional local time; months and days are computed on the calendar date, never converted between time zones. The user's time zone (default Europe/Rome) only decides "today" and the date of transactions created by the app (D-30). **v1 difference:** `date` is a `DateTime`; trends group by UTC month and the budget by the server's local month.

## Validation and DTOs

From step 3, every DTO is a Zod schema checked through Standard Schema, as the NestJS documentation describes ([validation](https://docs.nestjs.com/application/validation#schema-based-validation), [OpenAPI](https://docs.nestjs.com/openapi/introduction#standard-schema-zod-valibot)) (D-120, [ADR-0010](../adr/0010-validation-with-zod.md)). The schema validates the request, gives the TypeScript type and generates Swagger; there are no DTO classes and no `@ApiProperty`.

```typescript
// dto/create-import-template.dto.ts
export const createImportTemplateSchema = z
  .object({
    name: z.string().trim().min(1).meta({ example: 'Bank statement' }),
    matchWindowDays: z.int().min(1).max(90).optional().meta({ default: 7 }),
  })
  .meta({ id: 'CreateImportTemplate' });
export type CreateImportTemplateDto = z.infer<typeof createImportTemplateSchema>;

// dto/update-import-template.dto.ts
export const updateImportTemplateSchema = createImportTemplateSchema
  .partial()
  .meta({ id: 'UpdateImportTemplate' });

// import-templates.controller.ts
@Post()
@SerializeOptions({ schema: importTemplateResponseSchema })
@ApiResponse({ status: HttpStatus.CREATED, standardSchema: importTemplateResponseSchema })
create(@Body({ schema: createImportTemplateSchema }) dto: CreateImportTemplateDto) { … }
```

- **Where:** in the module's `dto/` folder: one file per request body or query, exporting the schema and its type (`createXSchema`, `CreateXDto`); every response of an area in one `<x>-response.dto.ts`; the fields that several schemas share in `<x>-fields.ts`. Other schemas derive from one with `.partial()`, `.pick()`, `.omit()` and `.extend()`.
- **Swagger:** `.meta({ id })` names the component; `.meta({ description, example })` documents a field. A response is documented with `@ApiResponse({ standardSchema })`, with `isArray: true` for a list. The rules of the document (D-154), which `test/openapi-document.e2e-spec.ts` checks on every route and field:
  - every route has a summary, `@ApiOperation({ summary })`: a JSDoc comment does not reach the document;
  - every response but a `204` has a schema, the one of `@SerializeOptions` for a success and `ApiError` (`src/common/api-error.schema.ts`) for an error, which `apiErrorsOf` adds;
  - a field has a description where its name is not enough: what `null` or leaving it out means, a default, an enum. `id`, `name`, `createdAt`, `updatedAt` and an `…Id` that is always there need none;
  - an amount says it is in cents: a description of its own replaces the one of `centsSchema` or `balanceSchema`, so it repeats the unit;
  - an example fits its schema.

  What holds on every route is in the introduction of the document (`setupSwagger`), not on each route.
- **Amounts:** `centsSchema` from `src/common/money.schema.ts`, `z.int()` within the bounds of `Int`; never a decimal, never a string (D-59). A sum, such as a balance, is `balanceSchema`, which may pass the bounds of `Int`; `sumToCents` reads the `bigint` of a raw `SUM`.
- **Dates:** `calendarDateSchema` from `src/common/calendar-date.ts`, `YYYY-MM-DD` with days the calendar has (D-30).
- **Ids:** `idSchema` from `src/common/id.schema.ts` for every id of a request, in a field or in a list, and `pathIdSchema`, the same with a description, for the `id` of the path: a UUID, read in lower case, as the database answers it. Services and repositories compare ids as strings and need no conversion of their own; only `AccountLock`, the entry other modules call, still makes one.
- **Text:** every text field of a request body, names and notes as much as an opaque token such as the search cursor, ends with `.check(noNulCharacter)` from `src/common/text.schema.ts`, after its `trim`, `min` and `max`. PostgreSQL `text` cannot hold a NUL character (`\u0000`): without the check the request reaches the database and answers `500`; with it, a `400` on the field (`name: must not contain a NUL character`, D-140). The check adds nothing to Swagger.
- **Query schemas** have no `.meta({ id })`: a named schema becomes a reference, which `@nestjs/swagger` does not expand into query parameters.
- **Integers in a query string:** through a shared strict parser in `src/common/`, to be written by the first module that takes one: digits with an optional sign, then the range. `z.coerce.number()` is not used for them: it reads an empty value as `0` and `12.00` as twelve. A client that wants no filter leaves the parameter out.
- **Optional and `null`:** a field that may be left out is `.optional()`. `.nullable()` or `.nullish()` only where `null` has a meaning, such as clearing a value in an update; the API contract of each step says where.
- **Defaults:** a request body schema has no `.default()`. The default is the Prisma `@default` written in the [data model](../domain/data-model.md), and `.meta({ default })` documents it. `.partial()` keeps defaults, so a default in a create schema would overwrite the stored value in every update that leaves the field out. Every module tests that its update schema parses `{}` to `{}`. A service that needs a default before the insert reads it from a named constant. Query schemas (page, limit) may have defaults.
- **Unknown fields:** `z.object()`, which drops them.
- **Responses:** every route that returns data has a response schema, applied with `@SerializeOptions({ schema })`. Fields not in it are not sent; a value that does not match it is a `500`, a server bug.
- **Errors:** a failed validation is a `400` through the global exception filter, each message prefixed by the path of its field (`limitValue: Too big: expected number to be <=2147483647`). An invalid id in the path (`Invalid UUID`), a body that is missing or is not an object, and malformed JSON have no field, so no prefix.
- **Environment:** one Zod schema, `src/common/env.schema.ts`, passed to `ConfigModule.forRoot({ validationSchema })`, with `z.coerce` for numbers; the code reads it through `ConfigService<Env, true>` and `get(key, { infer: true })`, so the defaults are written only in the schema (and, for the science client, in `science.constants.ts`). **An empty variable (`PORT=`) counts as unset** (D-124): it takes its default, or is reported as missing when it has none (`DATABASE_URL=`); the NestJS documentation leaves empty values unspecified, and `z.coerce.number()` alone would read `PORT=` as `0`. The rule is one `z.preprocess` over the whole object, so a variable added later follows it. A value of only spaces is not empty: a number made only of spaces is rejected, a text variable keeps it as it is. At startup an invalid environment stops the core with one line per variable, `PATH: message` (`PORT: Too small: expected number to be >=1`).

`StandardSchemaValidationPipe` and `StandardSchemaSerializerInterceptor` are registered globally in `app-setup.ts` next to the class-validator ones (since #91; before, a route's schema was never checked), and act only where a schema is declared; `test/validation.e2e-spec.ts` checks both systems side by side. **v1 difference:** the v1 DTOs, `@Serialize()` and `@ParseDecimal()` went with the v1 modules (#148). What is left of the old system is the science client's DTOs (class-validator and class-transformer decorators, `@SerializeDecimal()`) and the global `ValidationPipe` and `ClassSerializerInterceptor`, which no route exercises today. ADR-0010 has them go with the last v1 module; they stay until #96 rebuilds the science client, and go then.

## Multi-tenancy

Every model carries `userId`, with unique constraints and indexes scoped per user ([ADR-0001](../adr/0001-userid-on-all-models.md), D-18, from Schema v2).

Isolation is enforced by one mechanism, built before authentication (D-48), in `src/request-context/` and `src/prisma/`:

1. **Request context.** A middleware of `nestjs-cls` puts the request's user in the context of every request. Until authentication exists it is the fixed user of `FIXED_USER_ID` ([setup § Environment files](../development/setup.md#environment-files)); afterwards a JWT guard sets it (#62, #63), and nothing that reads the context changes. If that user is not in the database, the core starts with a warning and creates nothing: the seed creates it (D-135).
2. **Prisma extension.** `PrismaService` is a Prisma Client extended so that every model query is scoped to the user of the context: reads and deletes get `userId` in the `where`, updates in the `where` and in the `data`, creates in every row, upserts in the `where` and in both branches. The context wins over a `userId` passed by the caller, no write may set an `id` (ids come from the database and never change, D-127, D-138: the primary key is the one unique index without `userId`, and an id of another user's row would answer differently from a free one; the schema does not enforce it and raw SQL does not go through the extension), and an operation outside that list is refused. Repositories do not filter by hand. It is the only client of the application: the unscoped one stays inside `PrismaModule` (D-129), and lint refuses an import of `PrismaClient` outside `src/prisma/`, the seed and the tests.
3. **No user, no query** (D-128). A query with no user in the context throws before it reaches the database: a model query and a raw one (`$queryRaw`, `$executeRaw`) alike. Code that runs outside a request, such as the bootstrap of a user's categories, opens a context for that user, `cls.runWith({ userId }, async () => await …)`, and goes through the extension.
4. **No nested writes** (D-130). A nested `connect` on a composite relation writes the `userId` of the row it connects, so an update could move a row to another user, and the composite foreign keys do not catch it when the row has no other composite reference. A nested write on the other side of the relation (`category.update({ data: { monthlyBudgets: { connect } } })`) rewrites the `userId` of the connected rows the same way. The extension refuses every relation field in the `data` of a write; modules write related rows on their own, in one `$transaction`. A `cursor` of a query, which Prisma reads in a subquery, is scoped too; on `User` it is refused (point 5).
5. **`User`** has no `userId` (D-136): reads and updates reach only the row of the user in the context, an update writes no relation and no `id`, and creating, upserting or deleting a user is refused (the seed creates users until authentication). A `cursor` is refused too: there is no `userId` to scope it with, and a `count` from another user's id would tell whether that user exists.
6. **Raw SQL** (`$queryRaw`, `$executeRaw`) bypasses the scope of the extension: each raw query reads the user from the context, filters on it explicitly, and has its own isolation test. The extension only checks that the context has a user, and throws before the database when it has none (D-128); it does not add the filter. `$queryRawUnsafe` and `$executeRawUnsafe` are refused on `PrismaService` (D-130): they take a string that a value can end up concatenated into.
7. **References carry the owner** (D-111): every reference is a composite foreign key, so the database rejects a write that points to another user's row from any path. A reference to another user's row fails exactly like a reference to a row that does not exist, and the exception filter answers both with the same `409` (`DB_FOREIGN_KEY`), naming no constraint or field (D-137). It is a safety net: a module checks the references of a write first, through the extension, and answers `422` naming the field (D-143). Every unique constraint starts with `userId`, a constraint that a parent used to scope (`MonthlyBudget [userId, categoryId, month]`) included, so a row of one user never collides with a row of another: a unique constraint is checked before the foreign key, and without `userId` a write with another user's id would have answered `DB_CONFLICT` when that user had such a row, and told that it exists ([#158](https://github.com/fabogit/finances-dashboard/issues/158)). An unexpected error (`500`) is answered with a generic message, and its detail goes only to the log (D-137).
8. **The seed** (#90) runs outside the application, with its own Prisma Client, and writes `userId` on every row itself (D-129).

Every route with an `:id` answers `404`, never `403`, to another user's id. The procedure, with the tests each model, raw query and route adds: [`.agents/workflows/multi-tenancy-flow.md`](../../.agents/workflows/multi-tenancy-flow.md).

**v1 difference:** `userId` exists only on `Asset`, `Category` and `SavingsGoal`, defaults to `"demo_user"`, and no query filters on it.
