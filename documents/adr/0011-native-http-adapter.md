# ADR-0011: Native Node HTTP adapter

- **Status:** Accepted
- **Date:** 2026-11-19
- **Decisions:** D-52, D-121; amended by D-122 (2026-11-21), D-156 (2026-12-23), D-160 (2026-12-25) and D-172 (2027-01-02)

## Context

The core ran on Express, the adapter Nest uses when `NestFactory.create()` gets none and the one `nest new` still scaffolds. NestJS 12.3 added `@nestjs/platform-node`: its `NodeAdapter` runs Nest directly on `node:http`, with request and response objects that carry the Express-style helpers, so most Express middleware works unchanged. The NestJS documentation recommends it from 12.3, measures it about 50% faster than Express on lightweight routes, and plans it as the default in v13. Its first release is from 2026-10-27; D-52 placed the switch in M1, after three weeks of releases.

The adapter differs from Express on purpose in a few places, listed in [nestjs/nest#18063](https://github.com/nestjs/nest/pull/18063) and in the [HTTP adapters](https://docs.nestjs.com/http/performance#express-compatibility) page of the documentation. Each one had to be checked against this codebase before the switch.

**Example.** `POST /api/v1/categories` with `{"name": "P", "type": "NEEDS", "__proto__": {"isSystem": true}}`. On Express the body is accepted (`201`, the unknown key dropped by the `ValidationPipe`). On the Node adapter: `400`, `"message": "Object contains forbidden prototype property"`, before any pipe runs.

## Decision

**The core runs on `NodeAdapter` from `@nestjs/platform-node`, with no options** (D-121).

- `main.ts` passes `new NodeAdapter()` to `NestFactory.create<NestNodeApplication>()`; every end-to-end test builds its application through `test/create-app.ts`, which passes one to `createNestApplication()`, so the tests run on the same adapter. `test/static-assets.e2e-spec.ts` and `test/swagger.e2e-spec.ts` build the full application with `NestFactory.create()` and a `NodeAdapter`, as `main.ts` does.
- `trustProxy` and `querystringParser` are not set: the core reads no `req.ip`, has no `@Req()` or `@Res()`, and its query strings are flat. They are added when one is needed.
- The JSON body parser keeps its defaults, `limit` 100 kb and `onProtoPoisoning`/`onConstructorPoisoning` set to `'error'`: a body with a `__proto__` or `constructor.prototype` key is a `400`.
- The uploaded file is typed by a local `MulterFile` interface (`src/modules/transactions/interfaces/`), with the fields the upload reads. `@nestjs/platform-express`, `@types/express` and `@types/multer` are removed, and `multer` leaves `types` in `tsconfig.json`.
- `@nestjs/common`, `@nestjs/core`, `@nestjs/testing` and `@nestjs/platform-node` are on one version, the one in the lockfile: Nest releases them together, and 12.5.0 changed core and adapter together (middleware mounting, empty route parameters).

Before the switch, end-to-end tests pinned the behaviour on Express: the upload (a valid file, no file, a file over 5 MiB, a file that is not `.xlsx`, a file in another field), the helmet headers on an API response, a static file and the single-page fallback, the CORS preflight, a JSON body over 100 kb and malformed JSON. The same tests pass on the Node adapter.

### Express-specific pieces

| Piece | On the Node adapter |
| --- | --- |
| `helmet` (`app-setup.ts`) | Same headers on API responses, static files and the fallback (end-to-end). |
| CORS (`enableCors`) | Same preflight response, `204` with the allowed methods (end-to-end). |
| Upload (`FileInterceptor`) | Imported from `@nestjs/platform-node`, the same Multer 2.5.0 as under Express; same `201`, `422` and `400` responses (end-to-end). A file over 5 MiB is a `413` since D-122 ([Amendments](#amendments)). |
| `ServeStaticModule` (`@nestjs/serve-static` 12.1.1) | Serves through `useStaticAssets()`, with no `express` package; the fallback to `index.html` works (end-to-end). |
| Swagger (`/docs`, `/docs-json`) | Served through `useStaticAssets()`, unchanged: the UI, its assets and the OpenAPI document (end-to-end). Also checked by hand in the `fn-core` image. |
| `ValidationPipe`, and `StandardSchemaValidationPipe` from step 3 (ADR-0010) | Unchanged: both read the parsed body and query, which the adapter fills as Express did. Prototype keys are rejected before either pipe. |

### Deliberate differences, checked one by one

Each request was sent to the built application on Express and then on the Node adapter.

| Difference | Request | Express | Node adapter | Outcome |
| --- | --- | --- | --- | --- |
| Routes match by specificity, not by declaration order | The whole end-to-end suite; `GET /transactions/raw` next to `PATCH`/`DELETE /transactions/:id`, `:id` next to `:id/projection` and `:id/balance` | Pass | Pass | No route depends on declaration order. |
| Paths match case-sensitively, also in `exclude()` | `GET /api/v1/Categories` | `200`, the route | `404`, global error format | Accepted: clients use lowercase paths. |
| | `GET /API/v1/categories`, `GET /Api` | `200`, the route; `404`, global error format | `404`, `text/plain`, `Cannot GET …` | Accepted. `ServeStaticModule` matches `exclude` without case, so the fallback skips these paths; Nest's not-found handler is mounted under the case-sensitive `/api` prefix, so the router's default `404` answers, outside the global error format. |
| A string returned by a handler is `text/plain` | No handler returns a string | — | — | No effect. `Content-Type` of JSON responses, static files and Swagger is the same, `charset=utf-8` included. |
| `res.set()`/`res.type()` add no `; charset=utf-8` | The core calls neither | — | — | No effect. |
| `req.path` is the decoded path | No middleware of the core reads it | — | — | No effect. |
| No `ETag`, no `304` on API responses | `GET /api/v1/categories`, then with `If-None-Match` | Weak `ETag`, then `304` | No `ETag`, then `200` with the body | Accepted. The browser revalidates a stored `GET` response with `If-None-Match` on its own; it now gets the full body instead of a `304`. Only bytes are lost: Express computed the `ETag` from the finished body, so the server did the same work. Static files and Swagger assets keep `ETag`. |
| Route parameter over 100 characters | `PATCH /api/v1/transactions/<101 characters>` | `400`, invalid UUID | `414`, global error format | Accepted: identifiers are 36-character UUIDs. 100 characters: `400` on both. |
| Prototype keys in a JSON body | `POST /api/v1/categories` with `__proto__` or `constructor.prototype` | `201` | `400` | Kept (D-121), pinned by an end-to-end test. |
| Built-in body parsers | JSON over 100 kb; malformed JSON | `413`; `400` | `413`; `400` | Same (end-to-end). |
| Unmatched path outside `/api` with another method | `POST /some/page` | `404`, `text/html`, `<pre>Cannot POST /some/page</pre>` | `404`, `text/plain`, `Cannot POST /some/page` | Accepted: the router's default `404` on both, outside the global error format. |
| Query strings | `?categories=a&categories=b`, `?a[b]=1` | `200` | `200` | Same: both parse flat keys. |
| Other | Trailing slash, double slash, `HEAD`, malformed percent-encoding | — | Same status and `Content-Type` | No effect. |
| Server timeouts | — | `keepAliveTimeout` 5 s | 5 s | Same: both keep the defaults of `http.Server`. |

### Measurements (2026-11-19)

The built application (`node dist/main`, `NODE_ENV=production`) on the end-to-end database, on the same machine with other work running (load average 5 to 8). Express was measured before the switch, the Node adapter after it, then Express again from a saved build.

**Startup**, from spawning the process to the first `200` of `GET /api/v1/categories`, median of 10 runs: Express 1139 ms and 1164 ms, Node adapter 1149 ms. No difference.

**Throughput**, autocannon 8.0.0, 100 connections, 3 s of warm-up, 10 s per round, median of 3 rounds, requests per second:

| Route | Express | Node adapter | Express, again |
| --- | --- | --- | --- |
| `GET /api/nonexistent` (`404`) | 6294 | 8730 | 6524 |
| `POST /api/v1/categories`, invalid body (`400`) | 3838 | 4615 | 4206 |
| `GET /index.html` (static) | 11234 | 12392 | 11166 |
| `GET /api/v1/categories` (database) | 1087 | 1147 | 1024 |

About a third faster on the route that only crosses the framework, 10 to 20% faster with body parsing and validation, about 10% on static files. The route that reads the database is bound by the database: the difference stays within the noise.

## Alternatives considered

- **Stay on Express until v13.** Rejected: the switch costs the same later, and until then the core carries the slower adapter and Express's dependencies.
- **Fastify.** Rejected: its own request and response API and plugin model, `@fastify/static` and `@fastify/multipart` in place of the packages above, and no gain over the Node adapter in Nest's benchmarks.
- **`onProtoPoisoning: 'ignore'`**, to accept prototype keys as Express did. Rejected: no client sends them, and rejecting them closes a class of bugs before any pipe runs.
- **Keep `@types/multer` and `Express.Multer.File`**, as the File upload page of the documentation shows. Rejected: it keeps `@types/express` as a transitive dependency and the `Express` namespace in an application without Express, for two fields the upload reads.

## Consequences

- When NestJS 13 makes the Node adapter the default, `main.ts` and `test/create-app.ts` stay as they are.
- An end-to-end test builds its application with `createApp()` from `test/create-app.ts`; one built without an adapter fails at startup: `@nestjs/platform-express` is not installed.
- Paths are case-sensitive, and a mis-cased `/API/…` path gets the router's plain-text `404`.
- A new Express middleware is checked against the [Express compatibility](https://docs.nestjs.com/http/performance#express-compatibility) list first: `res.render()`, `res.download()`, `req.accepts()` and Express settings, among others, do not exist on the Node adapter.
- API responses carry no `ETag`. A route that needs conditional requests sets its own validator (from `updatedAt`, for instance, which also spares the server's work) and answers the `304` itself: the adapter does not, even when the handler sets `ETag`. A global middleware wrapping `res.send()` as Express does was rejected: a hash of every response and the adapter's fast path lost, to save bytes the application does not need to save.
- `nest new` still scaffolds Express: the adapter is a divergence from the scaffold ([setup § Divergences from `nest new`](../development/setup.md#divergences-from-nest-new)).

## Amendments

- **D-122 · The upload stops reading at 5 MiB and answers `413`.** The M1 review (#98) found that `FileInterceptor('file')` set no `fileSize` limit, on Express as on the Node adapter: the whole file was held in memory before the 5 MiB check of the validation pipe answered `422` (a 200 MiB part took the process from 109 to 512 MiB). The interceptor now passes `limits.fileSize` from `MAX_UPLOAD_BYTES`, so Multer stops at the limit and the upload answers `413` with `error: "Payload Too Large"` and `message: "File too large"`. The pipe keeps the same limit, with the same constant. Rejected: turning Multer's error back into a `422`, which keeps the old status at the cost of code that only maps one error onto another; and a Multer limit just above 5 MiB, which would answer `422` or `413` for the same mistake depending on the size. The v2 import (#93) states its own limit in the import flow.
  The v1 upload was retired in #148 (D-125); the limit comes back with #142 on a test-only route and with #93 on the import route.
- **D-156 · The core parses JSON bodies only.** The adapter registers two body parsers together, JSON and HTML forms (`application/x-www-form-urlencoded`), unless the application is created with `bodyParser: false`. No route reads a form, and a form is what a browser sends to another site without asking first, so the application is now created with that option and `configureApp` adds the JSON parser alone, `app.useBodyParser('json')`, with the same limits. A form reaches a route as no body: a route that needs one answers `400`, and a form over 100 kb is no longer a `413`, since nothing reads it. The options are in one place, `HTTP_APP_OPTIONS` in `app-setup.ts`: `main.ts` creates the application with `createHttpApp()`, and `test/create-app.ts` is the only place where the tests do. Rejected: leaving the form parser on and relying on the refusal of other sites alone, which leaves a second way in for a type of body nobody needs.
- **D-160 · An upload declares its size, and its limit is configuration.** With D-122 Multer stopped keeping the file at the limit, a constant, but read the rest of the body from the network before it answered: a 2 GB request held a connection until it ended. The limit is now the variable `UPLOAD_MAX_BYTES`, and `@FileUpload(field)` (`src/common/upload/`) brings a route all of it, with its errors in Swagger:
  - **Before the form is read**, a request without `Content-Length` answers `411 UPLOAD_LENGTH_REQUIRED`, and one that declares more than the limit and 64 KiB for the rest of the form answers `413 UPLOAD_TOO_LARGE`. The bytes are not counted: HTTP reads no more than the declared length. A script that sends in chunks is refused even with a small file.
  - **Multer applies the exact limit to the file**, with the same `413`. A request with no file, with more than one or with one in another field answers `400`.
  - **The connection of a refused upload** closes in two steps, as [RFC 9112 § 9.6](https://www.rfc-editor.org/rfc/rfc9112#section-9.6) describes: the answer leaves at once, then what still arrives is thrown away until the client closes, until as many bytes as the limit came, or for 5 s. Measured on this adapter, ten uploads each: closing with the answer lost it to a client that sends 6 MiB before it reads; leaving it to Node read 200 MiB out of 200; closing in two steps gave the answer to that client, to `curl`, to `fetch` and to Chromium, up to 200 MiB, and read about as much as an accepted upload.

  **In memory** the file is one buffer of the declared size (`upload.storage.ts`), and a text field of the form is at most 64 KiB. Multer's own storage keeps every piece as it arrives, and the client decides how the body is cut: 300 kB sent a byte at a time took 96 times their size, now less than once.

  What it does not cover: a client that sends more than the limit before it looks for an answer, or that sends slowly and gives up at the first failed write, can lose the answer; a limit set far below the default makes it more likely, because less is thrown away. A form that stays within the limit and is wrong, such as a file in another field, is answered when it has all arrived, as Multer does. A `403` or a `404` that comes before the upload route still leaves Node to read the whole body, as on every route. A JSON body sent to an upload route never gets there: the JSON parser runs before every route, and reads a body over its own limit to the end before its `413` (#193). The measurements are on Linux; elsewhere a browser may show a network error for a file far over the limit.

  It relies on two details: `res.end` is replaced on the refused response, because Node closes the connection when the response ends, and the limit takes the place of a placeholder in the OpenAPI document, because a decorator runs before the configuration is read. An end-to-end test covers each. Rejected: counting the bytes of a request that does not declare its size, more code for clients nobody has; and a reverse proxy in front of the core, which leaves it uncovered without one.
- **D-172 · `UPLOAD_MAX_BYTES` is at least 1 MiB.** With D-160 it could be 1 byte. It now sets the most rows of an import too, 300 for each MiB, so that a file that passes the upload fits in the confirmation ([import § Limits](../flows/import.md#limits)): below about 3.5 kB they would be none. A lower value stops the core when it starts, as the other values that are not valid do.
