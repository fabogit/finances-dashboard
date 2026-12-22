# 💰 Personal Finance Dashboard

A personal finance dashboard: accounts, transactions, transfers and categories in one place. It is being rebuilt as v2, one step at a time ([roadmap](./documents/product/roadmap.md)).

## 🏗️ Architecture & Stack

The system is built on a modern, modular architecture:

- **[Backend Core](./backend-core)**: NestJS 12 server running on Node 26. Handles business logic via a strict `src/modules/` architecture. Uses Prisma ORM 7 for PostgreSQL.
- **[Backend Science](./backend-science)**: Python FastAPI service running from `src/`. Computes forecasts and savings goal projections, with pandas and scikit-learn.
- **[Client Preview](./client-preview)**: Angular client. It shows sample data and does not call the core yet.

## 🚀 Quick Start (Docker)

### 1. Configure Environment

```bash
cp .env.compose_example .env.compose
```

### 2. Launch Services

```bash
cd backend-core
pnpm run docker:up
```

_Note: Make sure you have `pnpm` installed, or use `docker compose --env-file .env.compose up --build` from the repository root_

### 3. Fill the Database

A new database is empty, and nothing can be created without its user. Once the core is up, in another terminal:

```bash
cd backend-core
pnpm run docker:seed demo
```

The API is at [localhost:3000/docs](http://localhost:3000/docs). Other profiles: [seed.md](./documents/development/seed.md).

---

## 🧪 Testing

- **E2E Tests**: Run `pnpm run test:e2e:docker` in `backend-core`.
- **Unit Tests**: Run `pnpm run test` in `backend-core`.

---

## 📚 Documentation

- [Project documentation](./documents/README.md): architecture, decisions (ADRs), domain, roadmap, development setup.
- [AGENTS.md](./AGENTS.md): working rules for contributors and AI agents.
