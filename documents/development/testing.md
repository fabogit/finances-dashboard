# Testing

The verification commands, how the end-to-end tests get their database, and what CI and the weekly dependency audit run. Every pull request reports the output of the verification commands ([`AGENTS.md`](../../AGENTS.md#definition-of-done)).

## Verification commands

| What | Command | Where |
| --- | --- | --- |
| Types | `pnpm exec tsc --noEmit -p tsconfig.json` | `backend-core/` |
| Lint | `pnpm run lint` | `backend-core/` |
| Format | `pnpm run format:check` (`pnpm run format` rewrites the files) | `backend-core/` |
| Unit tests | `pnpm test` | `backend-core/` |
| End-to-end tests | `pnpm run test:e2e:docker` (needs Docker and `.env.test`) | `backend-core/` |
| Client lint | `pnpm run lint` | `client-preview/` |
| Client format | `pnpm run format:check` (`pnpm run format` rewrites the files) | `client-preview/` |
| Client tests | `pnpm test --watch=false` | `client-preview/` |
| Client build | `pnpm build` | `client-preview/` |
| Python environment | `uv sync --frozen` (see [setup.md](setup.md#python-environment)) | `backend-science/` |
| Python lint | `uv run ruff check` | `backend-science/` |
| Python format | `uv run ruff format --check` (`uv run ruff format` rewrites the files) | `backend-science/` |
| Python types | `uv run pyright` | `backend-science/` |
| Python tests | `uv run pytest` | `backend-science/` |
| Docker build checks | `docker build --check backend-core` and `docker build --check backend-science` | repository root |
| Core image | `docker build -t core-service:test backend-core`, then `docker run --rm core-service:test pnpm exec nest build` | repository root |
| Science image | `docker build -t science-service:test backend-science` | repository root |
| Compose files | `docker compose --env-file .env.compose -f docker-compose.yaml config --quiet` and the same with `docker-compose.test.yml` | repository root |
| Compose smoke | `./scripts/compose-smoke.sh`, then `docker compose --env-file .env.compose down` | repository root |

The core runs on the toolchain of `nest new` (ESM, Vitest, `oxlint --type-aware`) with oxfmt for formatting ([setup.md § Toolchain](setup.md#toolchain)). `pnpm run lint` and `pnpm run format:check` only report; neither rewrites files.

Run the Python commands when `backend-science/` or the contract with it changes, and the client commands when `client-preview/` changes. Run the Docker and Compose commands when a Dockerfile, a `.dockerignore`, a Compose file, `.env.compose_example` or `scripts/compose-smoke.sh` changes ([Docker and Compose checks](#docker-and-compose-checks)).

Useful variants, from `backend-core/`:

- one file or pattern: `pnpm test science`;
- one test by name: `pnpm test -t "should not retry a 500"`;
- watch mode: `pnpm run test:watch`;
- coverage: `pnpm run test:cov` (V8 coverage, report in `coverage/`);
- debugger: `pnpm run test:debug` (Vitest with `--inspect-brk`, files one at a time).

## End-to-end tests

`pnpm run test:e2e:docker` runs four scripts in order:

1. `db:test:up` starts `fn-postgres-test` from `docker-compose.test.yml` on port **5433**, with its data in memory (`tmpfs` at `/var/lib/postgresql`);
2. `db:test:push` applies the schema with `prisma db push`, using `.env.test`;
3. `test:e2e` runs Vitest with `vitest.config.e2e.ts`: `test/setup-e2e.ts` loads `.env.test`, and the `*.e2e-spec.ts` files run one at a time (`fileParallelism: false`), because they share the database;
4. `db:test:down` removes the container.

The domain modules come back one step at a time (#148, D-125; v1 stays readable at the tag `v1.0.0`). Three files test the accounts module (#91) on the real application, with its clock fixed (`test/support/ledger.ts`, which also writes transactions straight through the scoped client, without the transactions module): the examples of the [balances flow](../flows/balances.md) and its edge cases, DM-3 through the API, every error code of the module (`accounts`); BAL-7 and the account lock, with deterministic tests that hold the lock and see the requests wait in `pg_stat_activity` (`holdRowLock`, `send`, `lockWaiters` and `settled` from `test/support/locks.ts`): two writes on the same accounts in opposite orders without a deadlock, and a wait past the lock timeout answered `503` (`accounts-concurrency`); a `404` on every route with an `:id` for another user's account, closing, reopening and deleting it included, the `422` of a closure that names another user's account or category, and the isolation of each raw query of the module (`accounts-isolation`). Three files test the categories module (#92) the same way, with the rows of other areas (transactions, payees, rules, templates, budgets) written through the scoped client by `test/support/categories.ts`: the examples of the [categories flow](../flows/categories.md) and its edge cases, and every error code of the module (`categories`); the category lock, with a transaction and a rule action written on a category while it is being deleted and moved with it, two deletions that take each other's category as target without a deadlock, a target left free for the writes that keep its key, a category or target moved while the deletion waits and still found, a category created in a group being deleted refused after the deletion, a rename of a row deleted meanwhile answered with the module's `404`, a deadlock between a group deletion and a move of its target answered `503` on the side the database aborts, and a wait past the lock timeout answered `503` (`categories-concurrency`); CAT-7, a `404` on every route with an `:id` for another user's group or category, the `422` of a body reference to another user's row, and the isolation of each raw query of the module (`categories-isolation`). Four files test the transactions module (#74), with the accounts opened and the categories created through the API (`test/support/transactions.ts`): the examples of the balances flow that need a transaction (BAL-6, BAL-10, BAL-11), CAT-1 and CAT-3, the category and payee rules, the starting balance and adjustments through the transaction routes, and the search with its filters, `%` and `_` taken literally, and its cursor (`transactions`); the examples of the [transfers flow](../flows/transfers.md) and BAL-8, by hand, from a transaction, by linking two, and a side edited and deleted (`transfers`); the account lock of every write, with a transaction or a transfer against a starting balance moved at the same time, two transfers in opposite directions without a deadlock, the edit and the deletion of a side waiting for the other side's account, an edit that starts again when its transaction becomes a side or the other side's account is deleted while it waits, a transaction or an account deleted while a transfer, an edit or a deletion waits for it answered with the module's `422` or `404` and nothing written, a wait past the lock timeout on an account or on a category being deleted answered `503`, and a link the database aborts in a deadlock with a category deletion answered `503` (`transactions-concurrency`); a `404` on every route with an `:id` for another user's transaction, the `422` of every body reference to another user's row, a search that never reaches another user's rows, and the isolation of the account lock (`transactions-isolation`). Three files test closing, reopening and deleting an account (#134): the examples of the balances flow (BAL-9, BAL-12, BAL-14, BAL-15), GOL-8, D-114, the cases D-147 settles, and the rules that reference an account on the `edge` seed (`accounts-lifecycle`); a closed account through the transaction and transfer routes, BAL-16 (`closed-accounts`); a write queued before a closure moved with the balance and one after it refused, a forced deletion that locks the accounts of the other sides of its transfers and starts again, seen on its locks, when a transfer appears meanwhile, two forced deletions of the two accounts of a transfer, crosswise closures without a deadlock, and a wait past the lock timeout answered `503` on each route that takes the lock (`accounts-lifecycle-concurrency`). The other files cover what does not depend on a module: the HTTP adapter and its body parser, which reads JSON and no form (`http-body`), the writes from other sites (D-156), with the deletion of a category sent as a form, as a multipart form and with no body by a page of another site and of another port of this machine, the rows compared before and after, and `CORS_ORIGIN` (`cross-site`), the hosts the core answers to, on the API, Swagger and the static files, and `ALLOWED_HOSTS` (`allowed-hosts`), the query log, which has no parameter at any level (`query-log`), the Standard Schema pipe and serializer next to the class-validator pipe, on routes that exist only in the test application (`validation`), the static files and the single-page fallback, the security headers, CORS and the global error format (`static-assets`), Swagger, and every route of the accounts, categories and transactions modules in it (`swagger`), the rules of the OpenAPI document on the document of the application itself, with no test route: a route with no summary, a response with no schema, an error without `ApiError`, a serializer that is not the documented schema, a field whose name is not enough with no description, an amount that does not say cents, an example that does not fit ([architecture § Validation and DTOs](../architecture/overview.md#validation-and-dtos)) (`openapi-document`), that the application starts, and that its environment names the test database (`app`), an id in upper case in the path, in a field and in a list of the accounts, categories and transactions routes (`id-case`), and the request context with the fixed user and the warning when that user is missing (`request-context`). Four more files test the data layer on the test database, with a Prisma client from `test/support/database.ts`: the data-model examples DM-1 to DM-5, the column types, the unique constraints and the uniqueness of savings goals (`data-model`); the composite foreign keys, DM-6, the deletion and update behaviour of every reference, the deletion of a user, a write through `PrismaService` with another user's id for every reference, and the `409` `DB_FOREIGN_KEY` of a delete that a `RESTRICT` key refuses, through the Prisma Client and through raw SQL, over routes that exist only in the test application (`foreign-keys`); the per-user isolation of every model through `PrismaService`, from `Prisma.ModelName`, with the rows of `test/support/rows.ts` (`user-isolation`, [multi-tenancy-flow.md § Tests](../../.agents/workflows/multi-tenancy-flow.md#tests)); and DM-7, for every unique constraint that a parent used to scope: a write that references another user's row answers `409` `DB_FOREIGN_KEY` with or without a colliding row, and a duplicate of the same user answers `409` `DB_CONFLICT` with the fields, and a write that sets an `id` is refused the same for an id that exists and for a free one (D-138), through a route that exists only in the test application (`unique-scope`). One more file, `seed`, runs the seed generator ([seed.md](seed.md)) against the test database: every profile written exactly as built and identical after a reset, no reference that crosses users in `edge`, sixty months of `demo`, the refusal of a non-empty database, the rollback of a failing write, a missing schema, a database that is down, and the exit code for bad arguments. The API side of DM-3 is in `accounts`.

The test-only routes, `POST /api/v1/test/echo`, `GET /api/v1/test/ping`, `GET /api/v1/test/whoami`, `POST /api/v1/test/validated/…`, `POST /api/v1/test/rows/:model`, `DELETE /api/v1/test/rows/:model/:id` and `DELETE /api/v1/test/raw/rows/:model/:id`, exist only in the test application: `test/support/test-routes.controller.ts`, registered by `TestAppModule` next to `AppModule`, never in `src/`. A test builds its application with `createApp()` from `test/create-app.ts`, on the same HTTP adapter as `main.ts` ([ADR-0011](../adr/0011-native-http-adapter.md)); `createFullApp()`, from the same file, builds it as `main.ts` does, with `createHttpApp()` and `setupApp()` from `src/app-setup.ts`, so that the static files and the Swagger UI are served: `static-assets`, `swagger`, `cross-site`, `allowed-hosts` and `openapi-document` use it, the last one with `AppModule`. It takes variables of the environment to replace, such as `{ CORS_ORIGIN: 'http://localhost:4200' }`. Both create the application with `HTTP_APP_OPTIONS`; no test calls `NestFactory` or `createNestApplication()` itself. A route that comes back with a rebuilt module (the upload limit with #93 and #142, the science error mapping with #96) is tested on its own route, not on the test one.

An id in a test, unit or end-to-end, comes from `testId('checking')` in `test/support/ids.ts`, never written by hand: the same name always gives the same id. `MISSING_ID`, from the same file, is the id no row has. The only ids written out are the known values that `src/seed/ids.spec.ts` checks the function against.

If a run fails or is interrupted, the container stays up: `pnpm run db:test:down`. To apply a schema change to a test database that is already up, recreate it (`db:test:down`, `db:test:up`, `db:test:push`): its data is in memory, so `db push` never needs `--accept-data-loss`.

## Time zone

The unit and end-to-end tests run in `America/New_York`, locally and in CI (DM-1). A `DATE` column reaches JavaScript as a `Date` at midnight UTC, so code that reads it with the local getters (`getDate()`, `getMonth()`) is wrong only off UTC: on a machine in UTC, as CI runners are, every calendar-date test would pass whatever the code does. New York is behind UTC, so such code reads the previous day and the test fails. At the database level DM-1 checks the column types and the month computed in SQL, which no time zone changes; the time zone protects the tests of the code that reads dates, from the modules on (the API side of DM-1, ANL-3).

- `vitest.config.ts` and `vitest.config.e2e.ts` set `process.env.TZ` before the workers start, from `TEST_TIME_ZONE` in `test/support/time-zone.ts`. A `TZ` set outside, such as the runner's `UTC`, does not change it, so `ci.yaml` sets none.
- `test/setup-time-zone.ts`, the first setup file of both suites, fails every test file if the time zone is not that one.
- The opposite mistake, building a date with the local constructor (`new Date(2026, 10, 1)`), shows only ahead of UTC: tests of code that builds dates from text, such as the import parser, cover it on their own.

The tests pass without the science service running, as they do in CI.

## Docker and Compose checks

Four checks, each with the command CI runs ([CI](#ci)), so a failure reproduces locally. The image and Compose commands need Docker; the Compose ones need `.env.compose` ([setup.md](setup.md#environment-files)), whose variables come from `.env.compose_example`.

- **Build checks.** `docker build --check <folder>` runs Docker's [build checks](https://docs.docker.com/build/checks/) on the Dockerfile without building: a warning, such as an instruction whose case differs from the rest of the file, exits with 1. It runs on both Dockerfiles, before their builds.
- **Core image.** The build of `backend-core` with the allowlist `.dockerignore` (D-126), then `pnpm exec nest build` inside the image. A file the image needs and the allowlist leaves out fails here only if the build or the compile reads it: the build catches a missing `prisma/` (`prisma generate` cannot load the schema), the compile a missing `tsconfig.json`. It does not cover `src/` (the compile of an empty folder passes), `nest-cli.json` and `tsconfig.build.json` (Nest falls back to its defaults), nor `prisma.config.ts`, whose absence breaks the `prisma db push` that `fn-core` runs when it starts. The Compose smoke below covers what the build cannot.
- **Compose files.** `docker compose config --quiet` parses and interpolates the file and prints nothing when it is valid. It exits 1 on invalid YAML, an unknown key or an interpolation error. The services read `env_file: .env.compose`, which is not versioned and which `config` requires, so CI copies the example first (`cp .env.compose_example .env.compose`) and passes it again with `--env-file`, because `env_file:` does not feed the `${VAR}` interpolation. A variable that the Compose file uses and the file lacks only prints `The "<VAR>" variable is not set` and exits 0; CI fails on that message, locally check that `docker compose --env-file .env.compose -f docker-compose.yaml config --quiet 2>&1 | grep "is not set"` prints nothing.
- **Compose smoke.** `./scripts/compose-smoke.sh` is what CI runs: it builds and starts the stack of `docker-compose.yaml` (`up -d --build`), polls the core's `/docs` and science's `/health` every 3 s for up to 240 s (`SMOKE_TIMEOUT` changes it; `fn-core` has no healthcheck until [#96](https://github.com/fabogit/finances-dashboard/issues/96)), then checks, with `curl` and a timeout of 10 s each: `/` is the static page, `/accounts/42/budget` answers with the same page (the single-page fallback), `/docs` is HTML, `/docs-json` is OpenAPI JSON, and science's `/health` says `healthy`. The ports come from `.env.compose`. It covers what the core image build cannot: `src/`, `nest-cli.json`, `tsconfig.build.json` and `prisma.config.ts` (without the last one `fn-core` exits on `prisma db push`, and the script fails after the timeout with the container logs). The script leaves the stack up. Locally stop it with `docker compose --env-file .env.compose down`, **without `-v`**, which would erase the database volume; CI uses `down -v` on its throwaway runner. It needs the ports of the stack free (5432, 3000 and 8000 by default): a stack of another worktree must be down first.

## CI

`.github/workflows/ci.yaml` runs on every push and pull request to `main`, with no `paths` filter on the triggers, so the checks required by the `main` ruleset are always reported. A first job, `changes`, detects which side changed (`backend-core/`, `backend-science/`, `client-preview/`, the Compose files with `.env.compose_example` and `scripts/compose-smoke.sh`, or `ci.yaml` itself, which counts for all four; `backend-core/.nvmrc`, where `client-quality` reads its Node version, counts for the client too) and the other jobs run only for their side. A change to `backend-core/.dockerignore` falls under `backend-core/`, so it runs the core jobs, `core-build` included. A job skipped this way counts as passed, so a pull request that touches only the documents, or only the client (whose job is not required), can merge. The jobs:

| Job | Side | Steps |
| --- | --- | --- |
| `core-quality` | core | `pnpm install --frozen-lockfile`, `prisma generate`, `pnpm run lint`, `pnpm run format:check`, `tsc --noEmit` |
| `core-unit-tests` | core | `pnpm test` |
| `core-e2e-tests` | core | PostgreSQL 19.0 as a service, `prisma db push`, `pnpm run test:e2e` |
| `science-quality` | science | uv and Python 3.15, `uv lock --check`, `uv sync --frozen`, `ruff check`, `ruff format --check`, `pyright`, `pytest` |
| `science-build` | science | `docker build --check`, Docker build of `backend-science` (no push) |
| `core-build` | core | `docker build --check`, Docker build of `backend-core` (no push), `pnpm exec nest build` inside the image |
| `compose-check` | compose | `docker compose config --quiet` on `docker-compose.yaml` and `docker-compose.test.yml`, failing on an unset variable |
| `compose-smoke` | core, science or compose | `scripts/compose-smoke.sh` (build, start and check the stack), then `docker compose down -v`; it needs only `changes`, so it runs even when a `core-build` or `compose-check` is skipped |
| `client-quality` | client | `pnpm install --frozen-lockfile`, `pnpm run lint`, `pnpm run format:check`, `pnpm test --watch=false`, `pnpm build`; not a required check |

CI reads the Node version from `backend-core/.nvmrc` and the pnpm version from `packageManager` in `backend-core/package.json`, the same versions as local development and the core image; `client-quality` takes Node from the same file and pnpm from `client-preview/package.json`. `format:check` fails on unformatted code. The required checks of the `main` ruleset are `core-quality`, `core-unit-tests` and `core-e2e-tests`; `core-build`, `science-build`, `compose-check` and `compose-smoke` are not required. `docker-compose.yaml`, `docker-compose.test.yml` and the `core-e2e-tests` service use the same PostgreSQL minor version (`postgres:19.0-alpine`): raise the three together. The end-to-end tests depend on it: from PostgreSQL 18 on a delete that a `RESTRICT` foreign key refuses has SQLSTATE `23001`, not `23503` ([PostgreSQL 18 release notes](https://www.postgresql.org/docs/18/release-18.html)), and the tests expect `23001`.

### Dependency audit

`.github/workflows/dependency-audit.yaml` looks for known vulnerabilities in the locked dependencies (D-157) every Monday, and when it is started by hand (`gh workflow run dependency-audit.yaml`). It never runs on a pull request, so it is not a required check and blocks none. It installs no dependency of the project: both tools read the lockfiles.

| Job | Side | Steps |
| --- | --- | --- |
| `npm-audit` | core and client, one run each | `pnpm audit` for the whole list, in the summary of the run; `pnpm audit --prod`, which fails for any advisory; `pnpm audit --audit-level critical`, which fails for a critical one, development tools included |
| `python-audit` | science | `uv export --frozen`, then `pip-audit` on the result, which fails for any advisory |

A registry that does not answer fails the job too. The commands to run locally, what to do with an advisory and how to check that the schedule is still on: [`security-review.md` § D1 and § D4](../../.agents/workflows/security-review.md#d-dependencies-and-ci).

## Database sync method and CI

Until the MVP the end-to-end script and the `core-e2e-tests` job apply the schema with `prisma db push` (D-19). What a change of method must update is listed in [`AGENTS.md` § Database sync method](../../AGENTS.md#database-sync-method). There are no `migrate` scripts until then ([database-migration-flow.md](../../.agents/workflows/database-migration-flow.md#no-prisma-migrate)).

## Troubleshooting

| Problem | Likely cause | Fix |
| --- | --- | --- |
| Port 5433 already in use | A previous test container is still up | `pnpm run db:test:down`, or `docker rm -f fn-postgres-test` |
| End-to-end tests hang | Open handles (database connection, HTTP) | Make sure `afterAll` closes the application and the Prisma client |
| `ECONNREFUSED` in end-to-end tests | Test database not ready, or `.env.test` missing | Run the full `test:e2e:docker` script; check `backend-core/.env.test` |
| `Cannot find module '.prisma/client/default'` | Prisma client not generated for the installed `@prisma/client` (after `pnpm install` or `pnpm add`) | `pnpm prisma generate`, then run again |
| End-to-end tests fail at startup with `FIXED_USER_ID: …` | `.env.test` older than the variable, which is required (D-48) | Add `FIXED_USER_ID` from `backend-core/.env.test_example` |
| `format:check` fails | Unformatted code | `pnpm run format`, then commit |
| Unit tests fail after a schema change | Mocks or fixtures no longer match the generated Prisma types | Update the `*.spec.ts` files; run `pnpm prisma generate` |
| Python `ModuleNotFoundError` | Environment missing or not up to date | `uv sync` in `backend-science/`, then `uv run pytest` from there |
