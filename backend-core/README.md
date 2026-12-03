# 💰 Finance Dashboard - Backend Core

Backend Core engine for the Finance Dashboard project. Built with **NestJS**, **Prisma ORM**, and **PostgreSQL**.

## 🚀 Features

- **Transaction Engine**: Multi-stage import (CSV/XLSX -> Science Enrichment -> DB).
- **Automated Savings**: Linking categories to Assets and Savings Goals for real-time balance updates.
- **ML Projections**: Integration with Python Science Service for goal completion ETAs.
- **ACID Transactions**: Financial consistency guaranteed via database-level transactions.
- **Swagger Documentation**: Interactive API testing available at `/docs`.

---

## 🛠️ Prerequisites

- **Node.js**: 26, the patch in `.nvmrc` (>= 26.13.1)
- **pnpm**: 12, the version in `packageManager` (>= 12.18.0)
- **Docker**: For PostgreSQL and Science Service containers.

---

## 📦 Installation

```bash
# Clone the repository and navigate to backend-core
cd backend-core

# Install dependencies
pnpm install
```

---

## 🎬 Running the Project

### 1. Environment Setup

Copy the example environment files:

```bash
# In backend-core
cp .env.local_example .env.local
cp .env.test_example .env.test

# In the project root
cp ../.env.compose_example ../.env.compose
```

### 2. Run everything with Docker

From `backend-core/` (the script reads `../.env.compose`):

```bash
pnpm run docker:up     # PostgreSQL, the science service and this core (fn-core, port 3000, watch mode)
pnpm run docker:down
```

### 3. Run the core outside Docker

`docker:up` already runs the core on port 3000, so `start:dev` would collide with it. Start only the database and the science service instead:

```bash
# From the project root
docker compose --env-file .env.compose up -d db-postgres backend-science

# Then, from backend-core (uses .env.local)
pnpm run prisma:push
pnpm run start:dev     # watch mode
```

Full setup: [`documents/development/setup.md`](../documents/development/setup.md).

---

## 🗄️ Database Management (Prisma)

Until the MVP the schema is applied with `prisma db push`, without migrations. See [`.agents/workflows/database-migration-flow.md`](../.agents/workflows/database-migration-flow.md) before changing the schema.

```bash
# Apply the schema to the local database
pnpm run prisma:push

# Seed the local database
pnpm run prisma:seed

# Open Prisma Studio (UI for database)
pnpm run prisma:studio

# Generate Prisma Client
pnpm run prisma:generate
```

---

## 🧪 Testing

### Unit Tests

Unit tests for services and repositories; `pnpm run test:cov` writes a coverage report.

```bash
# Run all unit tests
pnpm run test

# Run with coverage report
pnpm run test:cov
```

### E2E Tests (Integration)

Requires a running test database.

```bash
# 1-step command (Docker up -> db push -> Test -> Docker down)
pnpm run test:e2e:docker

# Manual run (if test DB is already up)
pnpm run test:e2e
```

---

## CI/CD 🤖

The core is checked by the repository's GitHub Actions workflow, `.github/workflows/ci.yaml`, on every push and pull request to `main`:

1. **Quality**: Prisma Client generation, oxlint, oxfmt `--check` and `tsc`.
2. **Unit tests**: the Vitest suite.
3. **End-to-end tests**: against a PostgreSQL service container.

The core jobs run only when `backend-core/` or the workflow changes. Jobs, triggers and required checks: [testing § CI](../documents/development/testing.md#ci).

---

## 📚 API Documentation

Once the server is running, visit:
**[http://localhost:3000/docs](http://localhost:3000/docs)** (default)

---

## 🏗️ Architecture

For architecture, decisions and the roadmap, start from the [project documentation](../documents/README.md); agent rules are in [`AGENTS.md`](../AGENTS.md).
