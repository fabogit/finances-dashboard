# Development setup

How to get the stack running, with Docker or locally. Verification commands are in [testing.md](testing.md).

## Prerequisites

- **Node.js** 26, at the patch pinned in `backend-core/.nvmrc` (also the minimum in `engines` in `backend-core/package.json`; CI and the core image use the same version), managed with [fnm](https://github.com/Schniz/fnm), which picks it up from `.nvmrc`. On the maintainer's machine fnm is configured in the fish shell, so Node tooling (`node`, `pnpm`, `pnpm exec …`) runs from fish or from a shell where fnm is loaded (`eval "$(fnm env --use-on-cd)"`). Other commands work in any shell.
- **pnpm** 12 through corepack (`corepack enable pnpm`). Node 25 and later no longer bundle Corepack: install it once for each Node version with `npm install -g corepack@0.37.0` (the version used by the core image), then run `corepack enable pnpm`; the exact version is `packageManager` in `backend-core/package.json` and `client-preview/package.json`, and CI and the core image read it from there. Packages allowed to run install scripts are listed under `allowBuilds` in each `pnpm-workspace.yaml`. Never install with npm or yarn.
- **Docker** with Compose, for PostgreSQL, the full stack and the end-to-end tests.
- **[uv](https://docs.astral.sh/uv/)** for `backend-science`: it installs Python 3.15 (the version in `backend-science/.python-version`, used by CI and Docker too) and the locked dependencies.

## Environment files

None of these are versioned; each is created from its example.

| File | Created from | Used by |
| --- | --- | --- |
| `.env.compose` (repository root) | `.env.compose_example` | `docker compose`: ports, database credentials, `CORS_ORIGIN`, `ALLOWED_HOSTS`, `UPLOAD_MAX_BYTES`, `SCIENCE_SERVICE_URL`, `FIXED_USER_ID` |
| `backend-core/.env.local` | `backend-core/.env.local_example` | The core outside Docker (loaded unless `NODE_ENV=production`), the `prisma:*` scripts and `pnpm run seed` |
| `backend-core/.env.test` | `backend-core/.env.test_example` | End-to-end tests (database on port 5433) |

```bash
cp .env.compose_example .env.compose
cp backend-core/.env.local_example backend-core/.env.local
cp backend-core/.env.test_example backend-core/.env.test
```

The core validates its environment at startup. A variable left empty (`PORT=`) counts as unset and takes its default; `DATABASE_URL` and `FIXED_USER_ID` have none, so leaving either empty or out stops the core. A wrong value (`PORT=0`) stops it too, with one line per variable (`PORT: Too small: expected number to be >=1`). The schema, with every default and range, is `backend-core/src/common/env.schema.ts` ([D-124](../decisions.md)).

**Who can reach the core.** Until authentication exists, three settings keep the API on this machine:

- `HOST`, the address the core listens on, is `127.0.0.1` in `.env.local_example`. The default of the schema stays `0.0.0.0`, which the container needs; Compose publishes the port on `127.0.0.1` ([below](#run-with-docker)).
- `CORS_ORIGIN` is the one other origin whose pages may read the API and write to it in a browser. Without it there is none (D-148, D-156): a write from the page of another site, another port of `localhost` included, answers `403 CROSS_SITE_REQUEST`, and one the browser asks about first, such as a JSON body, stops at the question (`404` to its `OPTIONS`, a CORS error in the console). To call a local core from `ng serve`, set `CORS_ORIGIN=http://localhost:4200`: the origin as the browser writes it, with no path and no final slash, or the core does not start. `*` lets any page open in the browser read **and change** the data.
- `ALLOWED_HOSTS` adds names to the ones the core answers to, which are `localhost`, `127.0.0.1` and `[::1]`, on any port. Any other `Host` answers `403 HOST_NOT_ALLOWED`, static files and `/docs` included (D-156): a page can point its own domain at this machine, and for the browser it is then a page of the core. Names are separated by commas, with no scheme and no port (`ALLOWED_HOSTS=core.lan,192.168.1.10`), IPv6 addresses in square brackets; there is no wildcard. It is needed to reach the core by another name or by its address on the network, for instance with `HOST=0.0.0.0`. From a browser that also takes HTTPS in front of the core: the security headers tell it to load scripts and send requests over HTTPS on any host but this machine, so on plain HTTP `/docs` stays empty.

A request with neither `Origin` nor `Sec-Fetch-Site`, such as one from curl or a script, is not a page: only its `Host` is checked. A proxy in front of the core has to pass on a `Host` the core knows; `X-Forwarded-Host` is not read.

**The size of an upload.** `UPLOAD_MAX_BYTES` is the largest file an upload may bring, in bytes: 5 MiB (`5242880`) by default, at least 1 MiB (`1048576`), and at most 50 MiB (`52428800`), because the file is held in memory. With a value outside them the core does not start, and says so. Changing that line and restarting the core is enough: the errors and Swagger show the new limit (D-160). It also sets the most rows and text of an import, 1,500 rows with the default, up to 10,000 (D-172, [import flow](../flows/import.md#limits)). It does not raise the 10 MiB that an xlsx may have once decompressed.

### The fixed user

Until authentication exists (#62, #63), every request runs as one user, whose id is `FIXED_USER_ID` (D-48, D-135): the request context holds it, and the Prisma extension scopes every query to it ([architecture § Multi-tenancy](../architecture/overview.md#multi-tenancy)).

- It is required in each of the three files, and must be a UUID (`FIXED_USER_ID: Invalid UUID` otherwise). The examples carry one; CI sets its own in the `core-e2e-tests` job.
- The seed creates the user with that id, reading the same variable ([seed § The user](seed.md#the-user), D-133). The end-to-end tests create their own users.
- If the user is not in the database, the core starts anyway and logs a warning, `FIXED_USER_ID <id> is not in the database: create it with the seed`; it creates nothing. Until the seed runs, every list is empty and nothing can be created. With Docker, a fresh database is in that state until the seed service runs.

## Install

```bash
cd backend-core
pnpm install
pnpm prisma generate
```

## Run with Docker

From `backend-core/`:

```bash
pnpm run docker:up      # docker compose --env-file ../.env.compose up --build
pnpm run docker:down
```

| Container | URL | What it is |
| --- | --- | --- |
| `fn-postgres` | `localhost:5432` | PostgreSQL 19 |
| `fn-core` | `http://localhost:3000/docs` | NestJS, Swagger UI |
| `fn-science` | `http://localhost:8000/docs` | FastAPI docs |

Every port is published on `127.0.0.1` only, so the stack is reachable from this machine and not from the network: Docker's own firewall rules bypass ufw, and the credentials in `.env.compose_example` are public. The test database of `docker-compose.test.yml` (port 5433) is bound the same way.

On start `fn-core` runs `prisma generate`, `prisma db push --accept-data-loss` and `nest start --watch`, so the database always matches the schema; `fn-science` runs uvicorn with reload. Logs: `docker logs -f fn-core`.

`fn-core` mounts only `backend-core/src` and `backend-core/prisma`, and `fn-science` mounts `backend-science`: all three read-only (`:ro`). An edit there is picked up by the watch (`nest start --watch`, uvicorn's reload), which only reads; nothing in the containers writes into a mount, so no root-owned file can reach the working tree, and a write from inside fails with `Read-only file system`. `dist/` and `node_modules` live in the container, and every other file (`package.json`, the lockfile, `tsconfig*.json`, `nest-cli.json`, `prisma.config.ts`) comes from the image, so a change to one of them needs a rebuild, which `pnpm run docker:up` always does (`--build`). Nothing is mounted inside the bind mounts, so Docker creates no root-owned folder in the working tree ([D-126](../decisions.md)).

`fn-core` runs with `init: true` ([Compose `init`](https://docs.docker.com/reference/compose-file/services/#init)): the command stays `pnpm …` for D-19, and pnpm does not pass `SIGTERM` on to the watch, so without an init process `docker stop fn-core` waited for Docker's 10 s timeout and ended with exit code 137; with it, the stop takes under a second.

The core image gets only what `backend-core/.dockerignore` lets in: it is an allowlist (the package files, the TypeScript and Nest configuration, `prisma/` and `src/`), and environment files and specs stay out even inside those folders. A new file that the start needs is added there. `backend-science/.dockerignore` is an allowlist too (`pyproject.toml`, `uv.lock`, `.python-version` and `src/`; `package = false`, so no README): `tests/`, environment files and bytecode caches stay out of the image.

The core image has no C toolchain (no `python3`, `make` or `g++`): every dependency that builds on install downloads a prebuilt binary. A dependency that needs `node-gyp` adds `apk add python3 make g++` back to the `Dockerfile`, with the reason. The pnpm store and its metadata are BuildKit cache mounts, so a change to the lockfile does not download every package again.

To check the stack as CI does, `./scripts/compose-smoke.sh` ([testing.md](testing.md#docker-and-compose-checks)).

### Moving from PostgreSQL 17

The stack ran PostgreSQL 17 until #164. A `postgres_data` volume written by 17 does not start on 19: `fn-postgres` exits at startup, its log says `there appears to be PostgreSQL data in: /var/lib/postgresql`, and `fn-core` waits for a database that never becomes healthy. Two things changed: a new major version cannot open the data files of an older one without `pg_upgrade`, and from 18 on the official image keeps its data in a folder per major version under `/var/lib/postgresql` (`PGDATA=/var/lib/postgresql/19/docker`), where the volume is now mounted ([image README](https://github.com/docker-library/docs/blob/master/postgres/README.md)).

Nothing is deployed (D-55), so the local data is not upgraded: delete the volume and fill the database again with the seed. From the repository root:

```bash
docker compose --env-file .env.compose down -v    # removes the stack and its postgres_data volume: local data is lost
docker compose --env-file .env.compose up -d --build
cd backend-core
pnpm run docker:seed demo                          # once fn-core has applied the schema
```

`down -v` removes the volumes of this Compose project only: a worktree has its own (`finances-dashboard-<n>_postgres_data`). The test database needs nothing: its data is in memory.

## Run locally

**Core.** Start only the database, then the core with `.env.local`:

```bash
docker compose --env-file .env.compose up -d db-postgres     # from the repository root
cd backend-core
pnpm run prisma:push     # apply the schema (db push)
pnpm run start:dev
```

**Science.** From `backend-science/`, after `uv sync` ([Python environment](#python-environment)):

```bash
uv run uvicorn main:app --app-dir src --reload --port 8000
```

Set `SCIENCE_SERVICE_URL=http://localhost:8000` in `backend-core/.env.local` (the example already does).

## Python environment

`backend-science` is a [uv](https://docs.astral.sh/uv/) project: dependencies in `pyproject.toml` (runtime, and the `dev` group with pytest, pyright and ruff), exact versions in `uv.lock`. From `backend-science/`:

```bash
uv sync
```

It installs Python 3.15 if missing and creates `backend-science/.venv` with every dependency, dev group included. Each worktree gets its own `.venv`; uv's cache makes that fast. Run it again after pulling a change to `uv.lock`; `uv sync --frozen` installs exactly the lockfile, as CI and Docker do.

Then run any tool through uv, with no activation and no extra arguments: `uv run pytest`, `uv run pyright`, `uv run ruff check` ([verification commands](testing.md#verification-commands)). pytest and pyright find `src` and the environment through their settings in `pyproject.toml`.

**With direnv** (optional): `backend-science/.envrc` activates `.venv` and puts `src` on `PYTHONPATH`, so `pytest`, `pyright` and `uvicorn` work without `uv run`. Run `uv sync` first, then `direnv allow` once in `backend-science/`.

To add or update a dependency, see [science-service-flow.md § Dependencies](../../.agents/workflows/science-service-flow.md#dependencies).

## Seed

A fresh database is empty: the `fn-core` start only applies the schema. The profile-based generator (`empty`, `minimal`, `demo`, `edge`; D-31, D-131) fills an empty database on request:

```bash
cd backend-core
pnpm run seed demo                # outside Docker, with .env.local
pnpm run docker:seed demo         # against the running Compose stack, with .env.compose
```

Profiles, parameters, determinism, the fixed user and what to do when the database is not empty: [seed.md](seed.md). The v1 seed (`prisma/seed.ts`) was retired with the v1 modules (#148, D-125) and stays readable at the tag `v1.0.0`.

## Schema changes

The schema is applied with `prisma db push`, not migrations, until the MVP (D-19). Before changing `prisma/schema.prisma`, follow [`.agents/workflows/database-migration-flow.md`](../../.agents/workflows/database-migration-flow.md).

## Toolchain

`backend-core` follows what `nest new` generates in NestJS 12 for an ESM project (`@nestjs/schematics` 12.0.13), with oxfmt instead of Prettier (D-53):

- **ESM:** `"type": "module"`, `.js` extensions on relative imports, `import.meta.dirname`, top-level `await bootstrap()`.
- **Build:** `tsconfig.build.json` compiles `src/` only (`rootDir: ./src`) into `dist/`, which `nest build` and `nest start` empty first (`deleteOutDir`), in Docker too; `pnpm build && pnpm start:prod` runs `node dist/main`. `prisma/` and `prisma.config.ts` are not built.
- **Tests:** Vitest, `vitest.config.ts` (unit, `*.spec.ts`) and `vitest.config.e2e.ts` (`*.e2e-spec.ts`), with globals; decorator metadata works without SWC.
- **Lint:** `oxlint --type-aware` (`oxlint-tsgolint`), rules in `.oxlintrc.json`. Two rules are the repository's own, in `lint/naming-plugin.js` (D-164): `naming/boolean-name` and `naming/constant-literal`. They read the syntax only, not the types: a boolean is recognised by its annotation or its value, a value written by hand by its shape. `[TECHNICAL DEBT]` The [JS plugins](https://oxc.rs/docs/guide/usage/linter/js-plugins.html) of oxlint are in alpha: an update of oxlint may require changing them.
- **Format:** oxfmt, options in `.oxfmtrc.json`.
- **TypeScript** stays on 6.0: the Nest CLI depends on `typescript ~6.0` ([roadmap § Open risks](../product/roadmap.md#open-risks)).

`client-preview` keeps the Angular CLI toolchain (`ng test` on Angular's Vitest builder) and uses oxfmt and oxlint with the same rules as the core, without the ones of D-164.

### Divergences from `nest new`

| `nest new` | Here | Why |
| --- | --- | --- |
| Prettier | oxfmt, with the previous Prettier options (`singleQuote`, `trailingComma: all`, `printWidth: 80`) | D-53 |
| `vitest` and `@vitest/coverage-v8` ^4 | ^5.1 | Latest major, the one `client-preview` uses |
| `.oxlintrc.json` turns `no-explicit-any` off and `no-floating-promises` to error | The rules of the former ESLint setup (`@eslint/js` recommended, `typescript-eslint` `recommendedTypeChecked` and its overrides) at the same levels, except `no-floating-promises`, `no-unsafe-argument` and `ban-ts-comment`, a warning there and an error here, on top of oxlint's default `correctness` category. oxlint has 88 of the 89; `no-octal` is missing, and octal literals are already a TypeScript error in strict mode | Carry the existing rules over (#109); a warning does not stop CI, and a promise not awaited can hide a failed write (#180) |
| `vitest.config.e2e.ts` | Adds `setupFiles: ['./test/setup-time-zone.ts', './test/setup-e2e.ts']` (checks the [time zone](testing.md#time-zone), loads `.env.test`) and `fileParallelism: false` | The end-to-end files share one real database |
| Express (`@nestjs/platform-express`) | The native Node adapter, `NodeAdapter` from `@nestjs/platform-node`, in `main.ts` and in the end-to-end tests | D-52, [ADR-0011](../adr/0011-native-http-adapter.md) |
| `tsconfig.json` | Adds `noUnusedLocals`, `noUnusedParameters` and `forceConsistentCasingInFileNames` | Checks already in use |
| `tsconfig.build.json` | Adds `tsBuildInfoFile: ./dist/tsconfig.build.tsbuildinfo` | With `rootDir: ./src` and `incremental` the file lands next to the config, outside `dist/`, and survives `deleteOutDir`: tsc then finds it up to date and emits nothing into the emptied `dist/`. Inside `dist/` it goes with every emptying |
| `@nestjs/mau` and the `deploy` script | Absent | The project does not deploy to Mau |
| Generated `AGENTS.md` | Not used | The repository has its own |
| Scaffold scripts only | Adds `format:check`, `test:e2e:docker`, `db:*`, `docker:*`, `prisma:*` | Project tasks |

In `client-preview`, `tsconfig.app.json` and `tsconfig.spec.json` set `rootDir: ./src`: `oxlint-tsgolint` is built on TypeScript 7, which requires it. Recorded as D-57.

## Troubleshooting

| Problem | Likely cause | Fix |
| --- | --- | --- |
| Port 3000 or 8000 already in use | Another core or uvicorn process | `lsof -i :3000` (or `:8000`), then stop that process |
| `connection refused` on `localhost` while the stack is up | The ports are published on `127.0.0.1` only (#144), and a client that resolves `localhost` to `::1` without falling back to IPv4 does not reach them | Use `127.0.0.1` (`http://127.0.0.1:3000`) |
| `403 HOST_NOT_ALLOWED` | The core is reached by a name other than `localhost`, `127.0.0.1` and `[::1]` | Add the name to `ALLOWED_HOSTS`, in `.env.local` or `.env.compose`, and restart the core ([Environment files](#environment-files)) |
| `403 CROSS_SITE_REQUEST`, or a CORS error in the browser with a `404` to `OPTIONS` | A page of another origin, such as `ng serve`, writes to the core | Set `CORS_ORIGIN` to the origin of that page ([Environment files](#environment-files)) |
| `fn-core` restarts in a loop | Database unreachable or invalid `.env.compose` | `docker logs fn-core`; check `.env.compose` against `.env.compose_example` |
| `fn-science` does not start | Missing Python dependency | `docker logs fn-science`; check that the dependency is in `pyproject.toml` and `uv.lock`, then `docker compose --env-file .env.compose up --build` from the repository root |
| `fn-postgres` exits at startup, log: `there appears to be PostgreSQL data in: /var/lib/postgresql` | A `postgres_data` volume written by PostgreSQL 17 | [Moving from PostgreSQL 17](#moving-from-postgresql-17) |
| `fn-postgres` never becomes healthy | Port 5432 taken or a corrupted volume | Free the port; `pnpm run docker:down`, then `docker volume rm` the `postgres_data` volume (erases local data) |
| `node` or `pnpm` not found, or the wrong version | Shell without fnm loaded | Run from fish, or `eval "$(fnm env --use-on-cd)"` |
| `scripts/compose-smoke.sh` fails with `did not answer within 240s` | A container failed to start (the script prints `compose ps -a` and the last 200 log lines), or a port is taken by another stack | Read the logs it printed; `docker ps` and `ss -ltn` for the ports; the stack stays up, stop it with `pnpm run docker:down` |
| `fn-core` ignores a change to `package.json`, `tsconfig*.json`, `nest-cli.json` or `prisma.config.ts` | Only `src/` and `prisma/` are mounted; the other files come from the image | `pnpm run docker:up`, which rebuilds the image |
| An empty, root-owned `backend-core/dist`, or unused `backend_core_modules` and `backend_core_dist` volumes | Left by a stack started before #144 (D-126) | `rmdir backend-core/dist` (no `sudo`: the parent folder is yours); `docker volume ls`, then `docker volume rm` the two volumes |
| direnv does not activate the environment | `.envrc` not approved, or no `.venv` yet | `uv sync`, then `direnv allow` in `backend-science/` |
| `uv sync --frozen` fails, or `uv lock --check` fails in CI | `uv.lock` out of date with `pyproject.toml` | `uv lock` in `backend-science/` and commit `uv.lock` |
| `ModuleNotFoundError` in Python | `src` not on the path | pytest and pyright add it through `pyproject.toml`; for uvicorn pass `--app-dir src`, or use direnv |
