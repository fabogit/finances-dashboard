# Seed

The seed generator fills an empty database with the data of one **profile**, so that a new checkout, a demo or a manual test has something to look at. It is the `src/seed/` folder of `backend-core/` (D-31, D-131) and writes straight to the database: it does not go through the API or the modules, and it never uses the per-user Prisma extension (D-48). Because it must always match the current schema, a change to a model that touches data the generator creates updates the generator in the same pull request ([database-migration-flow.md](../../.agents/workflows/database-migration-flow.md)).

## Profiles

| Profile | What it holds | Used for |
| --- | --- | --- |
| `empty` | The fixed user and the [bootstrap categories](#bootstrap-categories); nothing else. | The state of a new user. |
| `minimal` | `empty` plus one checking account with its starting balance, a salary and a few bills, groceries and restaurants over the history. | A quick look, smoke tests. |
| `demo` | A whole household over `--months`: nine accounts (checking, deposit, card, second card, cash, a holiday fund, an off-budget brokerage account and mortgage, a closed account), payees with a default category (eight of them for Restaurants, CAT-4), two import templates with their mappings, the bank's own category on the purchases of groceries, restaurants, bars and fuel, fourteen rules (condition chains, references, `TRANSFER_TO`, an account condition, `ONE_OF`, the Esselunga rules of RUL-5 with a category of the user's own, "Big shopping", a regular expression, a condition on the bank's category), monthly budgets (fixed, percent of income, income), two savings goals (one with a projection that succeeds), and the transfers between accounts. | Showing the product; the base of the import tests. |
| `edge` | `demo` with the categories deformed, plus the cases the spec calls out: the data-model examples (a payment at 00:30, a repeated bank id, an account that nets to zero), a manual entry of −50.00 "Fuel" for IMP-6, two identical "BAR CENTRALE" rows for IMP-9, category deletion and rule examples, a future-dated row, import duplicates and a manual entry to match, an import template for a file without a header row, a rule and an account condition on an account that can be deleted, transfers from an off-budget account, accounts that are closed or have a balance adjustment, rules with no action or a condition with no references, one goal of every kind, and a **second user** with their own data: a transfer, an import template with a mapping and a default account, rules with account and payee references, a late-evening payment (DM-1). The goal of "Holiday fund" is the archived "Holidays" of GOL-9, next to the active "Emergency fund" on "Deposit". | Edge cases, per-user isolation. |

A row with an import hash or a bank id counts as imported, and the import offers only the others, the manual entries, as candidates (IMP-22, D-88). In `demo` and `edge` the salary, the rent, the bills and the purchases carry an import hash and an imported payee, and no bank id; the two "BAR CENTRALE" rows of IMP-9 have the hash and no imported payee. Other rows have a bank description but no hash, such as the fee "CANONE CONTO" and the interest: the import treats them as manual entries. The rows of DM-4, one on each of two accounts and one of the second user, carry a bank id and no imported payee. Every element of `edge` cites in a comment the spec example that justifies it (`DM-1`, `RUL-12`, `IMP-21`, …), so an example can be traced to its data.

## Running

From `backend-core/`, with `.env.local` created from its example ([setup.md](setup.md#environment-files)) and the schema applied (`pnpm run prisma:push`):

```bash
pnpm run seed demo
pnpm run seed demo --months 6 --seed 42 --today 2026-12-03
```

The script builds the application (`nest build`) and runs `dist/seed/main.js` with the variables of `.env.local`. Node cannot run the `.ts` files directly: the core imports with `.js` extensions, which type stripping does not resolve, so the generator is compiled with the application and covered by `tsc`, lint and format like the rest of `src/` (D-131).

| Parameter | Default | Meaning |
| --- | --- | --- |
| `<profile>` | required | `empty`, `minimal`, `demo` or `edge`. |
| `--months N` | 12 | Months of history before today, from 1 to 60. |
| `--seed N` | 1 | Seeds the pseudo-random numbers, a whole number up to 2³² − 1. |
| `--today YYYY-MM-DD` | today in `Europe/Rome` | The day the data is built for. |

It reads two variables: `DATABASE_URL` and `FIXED_USER_ID` ([The user](#the-user)). A bad option or a missing variable exits with **2** and lists the first group of problems it finds in full: an unknown option, then the values, then `DATABASE_URL`; a database that is unreachable, has no schema or refuses the write exits with **1**; success exits with 0 and prints how many rows it wrote per table.

**One transaction, empty database only.** The whole profile is written in one database transaction, in chunks of 1000 rows, so a failure leaves nothing behind. The generator refuses a database that already has a user, and tells you to run `pnpm run prisma:reset` first (it erases every row): it never merges into existing data. Before writing it validates the data it built against the invariants the database does not enforce (an account is closed at zero, a transfer is two rows with opposite amounts, a rule's operators fit its field, and so on), so a generator bug fails loudly instead of producing a database that the application would read wrongly.

**With Docker Compose.** The stack does not seed by itself: a start leaves the database empty, as the `fn-core` start only applies the schema (D-19). To seed a running stack, from `backend-core/`:

```bash
pnpm run docker:up                       # in one terminal, or with -d
pnpm run docker:seed demo --months 6     # builds the core, runs the generator once, removes its container
```

`seed` is a service of the `seed` Compose profile, so `docker:up` never starts it. It waits for the database to be healthy, not for `fn-core`, which has no healthcheck yet; when one is added (#96) the service can wait for `fn-core` to be healthy too. It reads `FIXED_USER_ID` from `.env.compose`.

To seed again, empty the database first. `pnpm run prisma:reset` reads `.env.local`, so it reaches the Compose database only if that file has the same port and credentials, as the unchanged examples do. With only `.env.compose`, remove the volume, from the repository root:

```bash
docker compose --env-file .env.compose down -v    # erases the local database
```

Then start the stack and seed it as above.

## Determinism

The same profile, `--seed`, `--today`, `--months` and `FIXED_USER_ID` give **identical data, ids and timestamps included** (D-132). Two empty databases seeded twice compare equal row by row, and the end-to-end test does exactly that for every profile.

- **Ids** are UUID v5 whose namespace is the user's id and whose name is the table and a natural key (`Account\0checking`), so an id does not depend on anything but those names. The exception is a transaction, whose key is its account and a counter per account, so it follows the order in which a profile creates the account's rows; that order is fixed in the code.
- **Random numbers** come from a small generator written for the project (mulberry32), not `Math.random`: its algorithm cannot change under a Node upgrade, and a unit test pins its first values.
- **Today** is a parameter. Without `--today` it is today in the user's time zone, so the data is not identical from one day to the next unless you pass the date. `createdAt` and `updatedAt` are that day at midnight UTC.
- **Dates** are built with `Date.UTC` and read with the UTC getters only; a unit test fails if the generator uses the local `Date` constructor or getters (the tests run in `America/New_York`, [testing.md § Time zone](testing.md#time-zone)). The same test lists the packages the generator may import, so it cannot grow a dependency on the application.

## The user

The generator creates the **fixed user** whose id is `FIXED_USER_ID`, the variable the core reads for the user it runs as (D-48, D-133). The seed validates it itself: it must be a UUID, and an empty value counts as unset. Every `.env.*_example` carries the same example value, so a seeded database is what a started core serves.

The second user of `edge` has an id derived from the first (`deriveId(userId, 'User', 'second')`), a different time zone (`America/New_York`) and data of their own, to show that one user never sees the other's rows. The fixed user's time zone is `Europe/Rome`.

## Bootstrap categories

The groups and categories every new user starts with, with their `systemKey` (D-28, CAT-8), are one list: `BOOTSTRAP_CATEGORY_GROUPS` in `backend-core/src/common/bootstrap-categories.ts`. It has no imports, so the application can use it when it creates a user, and the seed uses the same list (D-134). The groups are Income, Home, Food, Car, Health, Leisure, Shopping, Savings and Bank.

Every profile creates them, `empty` included. `edge` renames one (`GROCERIES` becomes "Supermarket") and deletes another (`ELECTRONICS`), as a user can (CAT-8): a system key identifies a category even after it is renamed.

## Data rules

- Every row has its `userId` written explicitly, and a reference to another row stays on the same user (D-111): the generator builds composite references from ids, never with a nested `connect`, which would take `userId` from the linked row ([multi-tenancy-flow.md](../../.agents/workflows/multi-tenancy-flow.md)). The end-to-end test searches the written `edge` data for a reference that crosses users.
- `nameKey` is always `toNameKey()` (D-110).
- A regular expression of a rule passes the check of the route that saves it (`regularExpressionProblem`, D-161).
- Amounts are integer cents, dates are UTC midnight, times are `1970-01-01` UTC.

## Example bank files

`backend-core/test/fixtures/bank-files/` holds the files of the import tests. Three (`fineco-account.csv`, `fineco-card.csv`, `duplicates.csv`) line up with the `demo` profile at `--today 2026-12-03`, `--seed 1`, `--months 12` (`FIXTURE_TODAY`): some rows already exist in the demo checking account, some are new, one is not booked and one matches the manual entry of `edge` (IMP-6, IMP-21). `bank-files.spec.ts` reads them with the parser of the import and the templates of `demo`, and checks that they still do.

The other four have the layouts of real exports, with invented data, and match no template of the seed; `src/modules/imports/file/example-files.spec.ts` reads them. `header-on-row-18.xlsx` and `header-on-row-19.xlsx` are two exports of one bank with a different number of lines above the header row; `money-in-and-out.xlsx` has two columns for the amount; `two-accounts.csv` has two accounts told apart by a column, a fee and a time.

The headers and the values of the first three, and those of the import templates of the seed, are invented: a template with the name of a bank does not read a real export of that bank.

## Known limits

- **[TECHNICAL DEBT]** `src/seed/` is part of the build of the application, and so of the production image, although only a command uses it. Cost: a few unused files in `dist/`. Fix: exclude it in `tsconfig.build.json` and build it with its own command, when the image size matters.
- **[TECHNICAL DEBT]** The rows' `importHash` is provisional until the import (#93) computes it as D-86 says; `provisionalImportHash` in `src/seed/import-hash.ts` is where to change it. Until then, imported rows in the seed do not dedupe against a real import.
- **[TECHNICAL DEBT]** The bank files are tied to `FIXTURE_TODAY`: another `--today` shifts the demo data and the files stop lining up. A test fixes the date, so only a manual import test with a different date is affected.
