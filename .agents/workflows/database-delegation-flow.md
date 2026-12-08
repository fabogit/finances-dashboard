---
description: Find in-memory data processing in NestJS services and move it into PostgreSQL through Prisma or parameterised raw SQL.
---

# Delegating work to the database

Aggregations, grouping, filtering and sorting belong in PostgreSQL, not in TypeScript loops. This workflow finds in-memory processing and moves it into the database. It is the procedure behind the analytics rewrite (#95).

All commands run from `backend-core/`. Prerequisites: the stack is running ([start-backend.md](start-backend.md)) and the schema is applied ([database-migration-flow.md](database-migration-flow.md)).

## 1. Find it

Signs that work can move to the database:

1. **Grouping or aggregating in code:** `Map`, `forEach`, `reduce` or `for…of` loops computing sums, counts or averages, for example per month.
2. **Filtering after the query:** `.filter()` on rows the database just returned.
3. **Sorting after the query:** `.sort()` instead of `ORDER BY` on an index.
4. **Date keys built in code:** `toISOString().slice(0, 7)`, `getFullYear()` and the like to group by month.
5. **Money summed as numbers:** `toNumber()` or `parseFloat` before adding amounts. Floating-point sums are wrong for money (the v1 analytics did this).

## 2. Choose the tool

| Scenario | Tool | Why |
| --- | --- | --- |
| Simple aggregations on fixed fields (`sum`, `avg`, `count`, `groupBy`) | Prisma Client API | Type-safe, no hand-written SQL |
| Grouping on expressions, such as the month of a date | `$queryRaw` with `date_trunc` or `to_char` | Prisma cannot group on expressions |
| Dynamic filters and complex joins | `$queryRaw` with `Prisma.sql` and `Prisma.join` | Composable `WHERE` clauses that stay parameterised |
| Running totals (balance history) | Window functions (`SUM(...) OVER (ORDER BY date)`) | Derived balances are cumulative sums ([ADR-0003](../../documents/adr/0003-derived-balances.md)) |
| Trees or recursive structures | Common table expressions | Avoids N+1 queries |

## 3. Rules for the query

- **Parameterise everything.** Never build SQL by concatenation or plain template strings; use the `$queryRaw` tagged template or `Prisma.sql`. `$queryRawUnsafe` with user input is forbidden.
- **Filter by user explicitly** (D-48). Raw SQL bypasses the Prisma extension that adds `userId` to ordinary queries, so every raw query reads the user from the request context (`this.cls.get('userId')`) and filters on it, and has its own isolation test ([multi-tenancy-flow.md § Tests](multi-tenancy-flow.md#tests)).
- **Group on the calendar date.** Transactions have a calendar `DATE`; group on it directly, without time-zone conversion (D-30).
- **Count what the analytics rules say.** Income and spending count the `REGULAR` transactions of on-budget accounts and the on-budget side of the transfers that cross the on/off-budget boundary; Net Worth counts everything (D-25, D-96, [ADR-0008](../../documents/adr/0008-transaction-kind.md), [analytics § What counts](../../documents/flows/analytics.md#what-counts)). Do not invent a filter.
- **Sums of cents are `bigint`.** Amounts are `Int` in cents (D-59, [ADR-0009](../../documents/adr/0009-money-in-integer-cents.md)); `SUM` and `SUM() OVER` on an `Int` column return `bigint`, which `$queryRaw` returns as `BigInt`, and `JSON.stringify` throws on it. Cast the total to `bigint` and convert it with `Number()` in the repository (exact up to 2^53). Never `::int` on a total: it overflows beyond 21,474,836.47, which a Net Worth with a property can reach.
- **Handle empty sets.** `COALESCE(SUM(t."amount"), 0)`; `COUNT(*)::int` to avoid `bigint`.
- **Quote identifiers.** PostgreSQL is case-sensitive with quoted names: `"Transaction"`, `"accountId"`.

## 4. Implement

- **Repository:** one method per aggregation (for example `getMonthlyTrends(filters)`), building the query with `Prisma.sql` and `Prisma.join` for optional filters, and returning typed rows.
- **Service:** calls the repository and maps rows to the response DTO; business rules stay here.
- Write the tests first, from the spec's examples (the `ANL-` examples for analytics).

## 5. Verify

1. **Service unit tests** (`*.service.spec.ts`): mock the new repository method; check the mapping, including totals in cents converted from `BigInt`.
2. **Repository unit tests** (`*.repository.spec.ts`): mock `$queryRaw` and check the parameters for each filter combination.
3. **The full verification** ([test-backend.md](test-backend.md)): end-to-end results must not change unless the issue says they should.

## Troubleshooting

| Problem | Likely cause | Fix |
| --- | --- | --- |
| `$queryRaw` returns `BigInt` | `COUNT(*)` is `bigint` in PostgreSQL | `COUNT(*)::int`, or `Number()` in the service |
| `TypeError: Do not know how to serialize a BigInt` | `SUM` of an `Int` column is `bigint` | `SUM(...)::bigint` and `Number()` in the repository; never `::int` on a total |
| Table or column not found | Unquoted identifier | Quote it: `"Transaction"` |
| `null` instead of 0 | `SUM` over no rows | `COALESCE(SUM(...), 0)` |
| `Prisma.join` fails | Empty array gives `IN ()` | Skip the condition when the list is empty |
| Totals wrong by cents, or overflowing | Amounts summed in code, or a total cast with `::int` | Sum in SQL, `::bigint` and `Number()` in the repository |
