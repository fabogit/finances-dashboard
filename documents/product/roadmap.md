# Roadmap

The v2 plan: milestones, the steps inside them and their order, how releases are tagged, how every milestone is closed, and the risks being watched. **Status is not tracked here**: see the [milestones](https://github.com/fabogit/finances-dashboard/milestones) and the project "Finance Dashboard Roadmap" on GitHub.

The plan rewrites the schema once, then rebuilds the modules flow by flow in dependency order (D-37), test-first from the examples in the specs (D-38, D-46). The code reuses what still fits (configuration, CI, Docker, validation, module structure).

## Milestones

Six MVP milestones grouped by theme, plus two after the MVP (D-45). Each MVP milestone ends with its own Review & consolidation issue ([below](#review--consolidation)).

- **M1 · Groundwork** — fixes that survive the redesign, documentation restructured with agent entry files, dependencies refreshed (NestJS 12), the core toolchain on the NestJS 12 project defaults, the science toolchain, the native HTTP adapter, the validation choice, the runtime on Node 26, the versioned index of the decisions, and the v2 specs. Step 1.
- **M2 · Ledger** — retiring the v1 modules, Schema v2 and the profile-based seed, per-user isolation with a fixed user, accounts with derived balances, category groups, transactions with `kind` and transfers, then closing, reopening and deleting accounts. Steps 2, 3, 4, 5.
- **M3 · Import** — payees and rules, then the guided import: templates, column mapper, stateless preview, layered deduplication, transfer detection. Steps 6, 7.
- **M4 · Planning** — monthly budget per category with its analysis, and savings goals on a dedicated account. Steps 8, 9.
- **M5 · Insights** — analytics aggregated in the database with the `kind` rules, Net Worth history, `ScienceClient`, then the goal projection and the adapted forecast. Steps 10, 11.
- **M6 · Client** — the minimal Angular client, one screen per closed API, then the `prisma migrate` baseline. Step 12. Closing M6 is the MVP, `v2.0.0`.
- **Post-MVP · Auth & multi-tenancy** — users, authentication, roles and the demo sandbox (#62–#65). Designed after the MVP; questions in [open-questions.md](open-questions.md).
- **Post-MVP · Backlog** — accepted ideas outside the MVP: subscriptions (#78), forecast split (#77), multiple currencies (#81), the HTTP `QUERY` method (#80), observability with `@nestjs/observe` (#114), suggestions for a template's cleanup lists from the user's data (#125), structured logs with a level and a format per environment (#200).

## Steps

1. **Groundwork** (M1)
   - Science client: timeouts, retries and real HTTP errors (#85).
   - Documentation restructured, ADRs, roadmap, `AGENTS.md` (#86).
   - Dependency refresh and NestJS 12 (#87), after #85 and #86.
   - Static fallback fix (#111) and client scaffold spec fix (#112), after #87.
   - Goal projection amounts no longer serialised as raw `Decimal` objects (#117), and CI required checks reported on pull requests outside the backend (#121).
   - Core toolchain on the NestJS 12 project defaults: ESM, Vitest, oxlint, with oxfmt instead of Prettier (#109), after #87 and #111, before the v2 tests are written (D-53).
   - Science toolchain: uv, `pyproject.toml` and ruff (#110), after #86; a different perimeter from #87, so the two can run in parallel (D-51).
   - Native HTTP adapter, `@nestjs/platform-node` (#88), after #87, #109 and #111, and not before 2026-11-17 (D-52); decided in [ADR-0011](../adr/0011-native-http-adapter.md) (D-121).
   - Validation with Standard Schema and Zod (#113), after #109 and before Schema v2, so the v2 DTOs are written once (D-54); decided in [ADR-0010](../adr/0010-validation-with-zod.md) (D-120).
   - Runtime on Node 26 LTS (#133), with no dependencies (D-116).
   - **v2 specs: data model and flow documents (#104)**, after #86 and **before Schema v2**: the data model and one flow document per MVP area, with numbered Given / When / Then examples (D-46, D-47).
   - Documents and issues aligned after the v2 specs (#128), after #104.
   - Versioned index of the decisions, where the next decision ID and ADR number are taken (#135) (D-119).
2. **Retire the v1 modules** (#148), then **Schema v2** (#89) and the **profile-based seed** (#90) (M2). The v1 modules (`assets`, `transactions`, `categories`, `goals`, `analytics`) and the v1 seed are removed before the schema changes, not adapted to it: steps 3 to 11 rebuild them from the v2 specs, so adapting them first would be thrown away (D-125, refines D-37). v1 stays readable at the tag `v1.0.0`; the core serves no domain route until step 3, and its end-to-end tests cover the cross-cutting behaviour on routes of the test application. Done alone, with no other session touching the code. Then **per-user isolation with a fixed user** (#108): the request context and the Prisma extension, before the modules that rely on them (D-48). Work that emerged during M2: the environment validated with Zod (#147), the Docker and Compose files (#144, #154), the CI checks of the images (#153), Node 26.14 (#155), PostgreSQL 19 (#164), `userId` in every unique constraint (#158), and two inputs that answered `500` (#170, #173).
3. **Accounts with derived balances** (#91): starting balance, reconciliation, adjustments (M2).
4. **Category groups and categories** (#92), with deletion that moves everything to a chosen category (M2).
5. **Transactions with `kind`, and transfers** (#74) (M2). Then **closing, reopening and deleting accounts** (#134), which needs both accounts and transactions (D-118), and categories for the category of its closing transfer.
6. **Payees**, then **rules** (#79) (M3), after the transactions they are applied to. Work that emerged during M3: writes from other sites and unknown hosts refused (#185), before the import brings real bank data and an upload; the [security check](#security-check) of every milestone (#187).
7. **Guided import** (#93): templates, mapper, preview, deduplication, transfer detection (M3).
8. **Monthly budget per category** (#75), with the budget analysis and the shared query of what counts as income and spending (M4).
9. **Savings goals on a dedicated account** (#94), without the projection (M4).
10. **Analytics aggregated in the database** (#95) and **Net Worth history** (#61) (M5).
11. **`ScienceClient`** and the test method across the core ↔ science boundary (#96), then the **goal projection** and the **adapted forecast** (M5).
12. **Minimal Angular client** (#97), screen by screen: accounts, categories, transactions, import, budget, dashboard (M6). Goals, payees and rules, and import templates stay API-only in the MVP; the dashboard shows the Net Worth history and the forecast, so it waits for steps 10 and 11 (D-112). The **`prisma migrate` baseline** comes before the review of M6 (D-19, D-153).

Every step ends with tests green, its flow document current and the seed updated. Large steps are split into more issues when they are reached, not before: issues for distant steps are written better once the earlier ones are closed.

### Dependencies

```mermaid
flowchart TD
    S1a["#85 Science client"]
    S1c["#86 Documentation"]
    S1d["#87 Dependencies + NestJS 12"]
    S1f["#111 Static fallback"]
    S1b["#112 Client spec"]
    S1t["#109 Core toolchain"]
    S1v["#113 Validation"]
    S1p["#110 Science toolchain"]
    S1h["#88 HTTP adapter"]
    S1s["#104 v2 specs"]
    S1n["#133 Node 26"]
    S1i["#135 Decisions index"]
    S2r["#148 Retire v1 modules"]
    S2["2 · Schema v2 + seed"]
    S2i["#108 Isolation"]
    S3["3 · Accounts, derived balances"]
    S4["4 · Categories"]
    S5["5 · Transactions and transfers"]
    S5c["#134 Closing accounts"]
    S6["6 · Payees and rules"]
    S7["7 · Import"]
    S7w["#185 Other sites refused"]
    S8["8 · Monthly budget"]
    S9["9 · Goals"]
    S10["10 · Analytics + Net Worth"]
    S11a["11 · ScienceClient"]
    S11b["11 · Goal projection"]
    S11c["11 · Forecast"]
    S12["12 · Angular client"]

    S1a & S1c --> S1d --> S1f --> S1t --> S1h --> S2
    S1d --> S1b --> S2
    S1t --> S1v --> S2
    S1c --> S1p --> S2
    S1c --> S1s --> S2
    S1n --> S2
    S1i --> S2
    S1h & S1v --> S2r --> S2
    S2 --> S2i --> S3 & S4
    S3 & S4 --> S5
    S5 & S4 --> S5c
    S4 & S5 --> S6
    S5 & S6 & S7w --> S7
    S4 & S5 --> S8
    S3 & S5c --> S9
    S5 & S8 --> S10
    S9 & S11a --> S11b
    S10 & S11a --> S11c
    S3 & S4 & S5 & S7 & S8 & S10 & S11c -. closed API .-> S12
```

### Working in parallel

- **The schema is the bottleneck:** everything after step 2 depends on it. No two open sessions change `schema.prisma` at the same time.
- **One milestone at a time.** No prompt, plan or code of the next milestone while the review of the current one is open. A plan can be written ahead only for the next issue of the same milestone, and is read again after the merge it depends on.
- **At most two issue sessions at once**, and only for these pairs: payees with the upload limit (#142); rules with import templates; steps 8 and 9; analytics with `ScienceClient`; the Net Worth history with the goal projection; the first client screen with the `prisma migrate` baseline. The limit is the maintainer's attention for reports and reviews, not the tooling. The second to merge rebases.

## Work that emerges

Work found along the way goes to the first place that applies:

1. **The open issue**, when one of its acceptance criteria cannot pass without it, or the defect is in code its pull request adds.
2. **The scope of a later issue**, when it concerns code that issue will build or rewrite.
3. **A new issue in the current milestone**, only when it blocks an open issue of the milestone, when `main` has wrong data, data loss, or an isolation or security gap, or when it costs much more later, such as a schema change before the modules that use it. The issue says which reason applies.
4. **The review of the current milestone**, as a known item, for everything else about code the milestone delivered. Version upgrades go here, once per milestone, unless they fix a vulnerability.
5. **The backlog**, for ideas and improvements with no defect behind them.

Work handed from one issue to another is written in the `### Scope` of the issue that receives it, with its origin (`from #91`), before the pull request that hands it over is merged. When a milestone opens, every example of its flow documents is owned by exactly one issue; a part that issue cannot test yet is handed over by name.

## Versioning

One version for the whole repository (D-42):

- `v1.0.0` is the first generation, the system before the redesign.
- Each milestone closes with a pre-release on `main`, tagged after its review: `v2.0.0-alpha.1` for M1, `v2.0.0-alpha.2` for M2, and so on to M5. In M6, `v2.0.0-beta.1` is tagged when every screen is in, before the review; the MVP is `v2.0.0`, tagged when M6 closes. Tags go per milestone, not per step.
- Tags are annotated, on the merge commit on `main`, after a release commit that aligns the version in `backend-core/package.json`, `client-preview/package.json`, `version` in `backend-science/pyproject.toml` and `__version__` in `backend-science/src/main.py`.
- The version is written the same in all four, Python included: `2.0.0-alpha.1`, a spelling PEP 440 accepts and normalizes to `2.0.0a1`, which is what `uv.lock` (refreshed with `uv lock` in the release commit) and the package metadata show (D-123).

## Review & consolidation

Every milestone M1–M6 ends with an `M<N> · Review & consolidation` issue (#98–#103) that depends on all the other issues of the milestone. Per-issue verification looks at one pull request at a time; this step catches what only shows across pull requests.

1. **Analysis**, read-only, on `main`: one agent per dimension, and an adversarial check of each finding. The dimensions:
   - documentation conformance: code against `documents/`, flows, ADRs, and the specs against the code (D-46);
   - bugs and edge cases, especially money precision (cents), calendar dates and per-user scoping;
   - duplication and dead code across the milestone's pull requests;
   - test gaps, especially across the core ↔ science boundary;
   - dependencies (`pnpm outdated`, `uv tree --outdated` in `backend-science/`);
   - the `demo` seed profile exercises what the milestone added;
   - the agent workflows in `.agents/workflows/` still match the code and the commands;
   - an end-to-end check with `docker compose`.

   Security is not a dimension of the review: it has [its own issue](#security-check), closed before.

   Code from v1 that the milestone did not touch is reported only when it worsens an [open risk](#open-risks) or blocks the milestone.
2. **Findings** posted as one checklist comment on the issue, each tagged **bug**, **refactor**, **docs** or **defer**.
3. **Triage** with the maintainer: fix now, new issue in a later milestone, or drop. Fix now only code this milestone delivered, without abstractions for later steps. The outcome of every finding, with its pull request or issue, is posted as a comment before the first fix; a deferred finding goes into the target issue's scope.
4. **Fixes** in small pull requests, one per theme, bug fixes separate from refactors, tests green before and after. The last pull request closes the issue. A new decision gets an ADR or goes in its flow document.
5. **Close-out:** `documents/` current, [open risks](#open-risks) updated, the `docker compose` check run again on `main`, a short retro as a comment on the issue.

M1 (#98) pilots the step.

## Security check

From M3 on, every milestone has a security issue, `M<N> · Security check`, next to its review (D-157). The review of M2 had security as one of its dimensions and still missed that a page of another site could write (#185): the defence had been read, not attacked, and the accepted risk was written where nobody looked at it again. The checks, each with its command and the answer to expect, are in [`security-review.md`](../../.agents/workflows/security-review.md). Three moments:

1. **When a milestone opens:** which new surfaces does it add? The answers become acceptance criteria of its issues, and its security issue is created with them.
2. **In a pull request:** only the checks that concern what it adds, by the Definition of Done in [`AGENTS.md`](../../AGENTS.md#definition-of-done).
3. **At the end of the milestone:** the whole list on `main`, once its other issues are merged, then one pass by an agent that has not read the list. Findings, triage and fixes go as in the review. The security issue closes before the review, which depends on it, so that the two never fix the same code at the same time.

The rules:

- a defence counts as valid only after an attack on it, with the real answer reported;
- only generated data, on this machine;
- an exploitable gap does not wait for the end of the milestone: it gets its own issue ([Work that emerges](#work-that-emerges), rule 3);
- the repository is public: an issue describes the problem and the fix of a vulnerability, not the steps to exploit it;
- an accepted risk goes in [Open risks](#open-risks) with its reason, what reopens it and the milestone that looks at it again.

**Known vulnerabilities in the dependencies** are looked for every week by a job of GitHub Actions of its own (#187), which never blocks a pull request. It fails for any advisory in a production dependency of npm or in a Python one (`pip-audit` gives no severity), and for a critical one in a development tool of npm; it lists the others. An advisory with no fix is accepted one at a time, by its id, by the maintainer, and becomes an open risk. From `v2.0.0` the alerts of Dependabot can replace the job for the core and the client; for Python only if GitHub's [dependency graph](https://docs.github.com/en/code-security/reference/supply-chain-security/dependency-graph-supported-package-ecosystems) reads `uv.lock`, which it did not list on 2026-12-24. Dependabot opens no pull request (D-39).

## Open risks

- **Documentation drifting from the code.** The v1 documents had drifted far enough to contradict the code and each other; the redesign started from there. Mitigated by writing the specs before the code (D-46), by the Definition of Done (every behaviour change updates its spec) and by the conformance check in every Review & consolidation.
- **The schema as a bottleneck.** Every module depends on it. An issue declares when it touches the schema, and two open sessions never change it at the same time; with `db push` and a reset a conflict can be resolved, but it costs.
- **Database sync method tied to CI and scripts.** The schema is applied with `prisma db push` until the MVP, then a `prisma migrate` baseline (D-19). Every place that applies the schema (Dockerfile, CI, scripts) must follow the same method ([`AGENTS.md` § Database sync method](../../AGENTS.md#database-sync-method)): a mismatch already broke CI once (fixed in #83). The leftovers of `migrate` were removed in #89, and `prisma:reset` resets with `db push --force-reset`.
- **No durable data before the migrate baseline.** `db push` with resets erases the database, so the maintainer's own data cannot live in it yet. Accepted: imports must be repeatable, the bank files stay the source, and the baseline comes in M6, before `v2.0.0`, before any data that cannot be rebuilt.
- **No authentication before the post-MVP milestone.** Per-user isolation is enforced since #108 (D-48): the request context and the Prisma extension scope every query to the user of the request ([architecture § Multi-tenancy](../architecture/overview.md#multi-tenancy)). Until authentication exists, every request runs as the fixed user of `FIXED_USER_ID`, so whoever reaches the core acts as that user: nothing beyond the generated `demo` data should be exposed publicly. The example files keep the core on loopback, and by default no page of another origin can read it (D-148) or write to it, nor reach it through a domain of its own (D-156). Whatever is not a browser page, on this machine or on a network the core is opened to, still can.
- **The science service answers an unexpected error with the text of the Python exception.** Its `500` carries `str(e)`, for example for amounts too large to compute. The core's client of the service (`ScienceService`) also writes that text in its own log, and the detail of a refused body, which can repeat its values: D-171 covers only the exception filter. Accepted: its port is published on loopback only, and no route of the core calls it before M5. Reopened if the port is published elsewhere, or when a route of the core calls it. Closed in M5 by `ScienceClient` (#96).
- **Reading a bank file stops the core.** While it reads a file it answers nothing else: about a quarter of a second with an ordinary one of 1,500 rows, about 3 s with an xlsx made on purpose, which the limits of the reader bound (D-169, D-172). A csv made on purpose takes longer as `UPLOAD_MAX_BYTES` grows, because only that variable bounds its content. Accepted: there is one user, and the port is published on loopback only. Reopened by authentication (#62), when one user could stop the others: the file is then read in a worker thread.
- **A request refused before its route is read to its end.** After a `403` of the checks on every request, or a `404`, Node goes on reading the body and throws it away, for as long as the client sends: it costs a connection and bandwidth, not memory. Only a refused upload closes its connection (D-160). Accepted: the port is published on loopback only, and it was so before. Reopened if the port is published elsewhere, or by authentication (#62), whose `401` would behave the same. Looked at again in #193, which chooses where the closing of a connection belongs.
- **The log of PostgreSQL can have the values of a row that the database refuses,** whatever the core writes in its own (D-171). Accepted while the database holds only generated data. Settled in #193, before the confirmation of an import is merged.
- **The Content-Security-Policy allows `unsafe-inline` and `unsafe-eval`,** so it would not stop a script that reached a page. Accepted: no page shows data of the user yet, and the API answers JSON with `nosniff`. Reopened by the first page that shows a name or a description. Looked at again in M6, with the client (#97).
- **Science "no result" outcomes still answered as 200 with an error body.** Since #85, failed calls to Python get timeouts, retries and real HTTP errors (502, 503, 504). Insufficient history, invalid dates and unreachable goals are still passed through by Python as `200 { error }`; the core has no route that calls the forecast or the goal projection since #148, so nothing reaches a client until they are rebuilt. They follow D-49 (422 for insufficient data, an explicit outcome for unreachable goals): both change in M5, on `ScienceClient`.
- **Toolchain holds (#87, checked again in #109 on 2026-11-09, in #98 on 2026-12-03 and in #99 on 2026-12-22).** Majors held back, each with its reason:
  - **TypeScript 7.** The Nest CLI (`@nestjs/cli` 12.0.15 depends on `typescript ~6.0.2`) and Angular 22 (`<6.1`, 22.3 included) cap TypeScript at 6.0. `ts-jest` and `typescript-eslint`, the other caps, left with #109.
  - **Prisma 8.** The first stable release, 8.0.1, came out on 2026-12-22, after the dependency updates of #99. It has no `@prisma/client`: the queries, and the extension that scopes them to the user, would have to be ported, so the move is a migration of its own, weighed in the next review. Prisma 7 receives fixes for 18 months after that release. npm's `latest` tag of `prisma` points to a release candidate of 8, so Prisma stays pinned to `^7.10`: never `prisma@latest`.
  - **`@types/node` 27 and later.** The types follow the Node 26 LTS runtime (#133).

  **Spike of #109 (2026-11-09), passed:** with `"type": "module"` and Vitest 5.1 without SWC, the Prisma client (`prisma-client-js`, `@prisma/client` 7.10), supertest, `ValidationPipe` with decorator metadata and the v1 `Decimal` serialisation work in the unit and end-to-end tests; no hold, and the D-50 fallback (keeping the previous test runner) was not needed. The only test change was a `require()` turned into `await import()`. The toolchain of the core is now the `nest new` one with oxfmt ([setup § Toolchain](../development/setup.md#toolchain)). `@angular/animations` is deprecated in Angular 22 and still used by `provideAnimationsAsync` in `client-preview`.
- **Tests across the core ↔ science boundary.** The end-to-end job runs without the science service, so an outcome that Python produces, such as the `422` for insufficient history that the core translates (GOL-6, ANL-5), cannot be reached there. The method is chosen in #96, before the goal projection and the forecast: the science service in the end-to-end job, or contract tests in pytest with a mirroring mock in the core. The M1 review found that the core's mocks already differ from what Python returns (#98, F-25).
- **Calendar dates in a UTC test environment.** A `DATE` column reaches JavaScript as a `Date` at midnight UTC; code that reads it with local getters is wrong only off UTC, so DM-1 and ANL-3 would pass on a machine in UTC whatever the code does. **Mitigated (#89):** the unit and end-to-end suites run in `America/New_York`, locally and in CI ([testing § Time zone](../development/testing.md#time-zone)). That zone is behind UTC, so it catches dates read with the local getters, not dates built with the local constructor, which shows only ahead of UTC: the import parser (#93) covers that case in its own tests.
- **An incomplete application between steps 2 and 11.** The modules are rewritten one flow at a time, so the application is not usable end to end in between. Accepted: there are no external users.
