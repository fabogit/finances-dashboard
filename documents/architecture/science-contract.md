# Science service contract

The HTTP contract between `backend-core` (NestJS) and `backend-science` (FastAPI). Python is a computation service, optional and degradable ([ADR-0005](../adr/0005-python-science-service-rest.md)); this document describes what is exchanged and what happens when the call fails.

A change to an endpoint or a Pydantic model updates, in the same pull request, this document and the TypeScript DTOs in `backend-core/src/modules/science/`.

## Configuration

- The core calls Python through `ScienceService` (`backend-core/src/modules/science/`), configured by environment variables validated at startup:

  | Variable | Default | Meaning |
  | --- | --- | --- |
  | `SCIENCE_SERVICE_URL` | `http://backend-science:8000` | Base URL of the Python service: the container name in Compose, `http://localhost:8000` when running locally |
  | `SCIENCE_TIMEOUT_MS` | `10000` | Timeout of the whole call, retries included, in milliseconds (integer from 1 to 2,147,483,647, the largest delay a Node.js timer holds) |
  | `SCIENCE_RETRY_COUNT` | `2` | Retries after the first attempt, for transient failures only (integer from 0 to 10) |

  The defaults of the timeout and the retries, and the reasons behind them, live in `science.constants.ts`; the default URL is set in the environment schema, `src/common/env.schema.ts`.
- The service runs with uvicorn on `src.main:app`, port 8000. Interactive docs at `/docs` and `/redoc`.
- Its version is `__version__` in `backend-science/src/main.py`, kept equal to the repository version (D-42).

## Endpoints

### `GET /health`

Returns `{ "status": "healthy", "service": "backend-science" }`.

### `POST /forecast`

Forecast of income, expenses and balance for the next three months. The v1 route that called it, `GET /analytics/forecast`, was retired with the v1 modules (#148); the forecast routes come back with #96.

- **Input:** `{ "transactions": [ProcessedTransaction], "std_deviation_threshold": 0.2 }`. The threshold (0.0–1.0) decides how loosely a recurring expense counts as fixed.
- **Logic:** monthly totals with a linear-regression trend; recurring items (at least three occurrences with low variance) are the fixed part; variable = total − fixed.
- **Output:** a list of `{ "date": "YYYY-MM", "income": Flow, "expense": Flow, "balance" }`, where `Flow` is `{ "total", "fixed", "variable" }`; the amounts are `Decimal` in v1.
- **v2:** kept, with every amount in integer cents, `balance` included (D-59, [Types](#types)), and with its input filtered by transaction kind: `REGULAR` transactions of on-budget accounts plus the on-budget side of transfers that cross the on/off-budget boundary (D-35, D-96, [ADR-0008](../adr/0008-transaction-kind.md)). Income and expenses are still split by sign (D-100); see the [analytics flow](../flows/analytics.md#forecast-input).

### `POST /goals/projection`

Estimated completion date of a savings goal. The v1 route that called it, `GET /goals/:id/projection`, was retired with the v1 modules (#148); the projection comes back in M5, on `ScienceClient` (#96).

- **Input:** `{ "transactions": [ProcessedTransaction], "target_amount", "current_amount" }`; the two amounts are `Decimal` in v1.
- **Logic:** the history is summed by month. With two months or more, a linear regression gives the monthly saving velocity; with one month, the average. The confidence depends on the number of months, not on the variance: `HIGH` from four months, `MEDIUM` with two or three, `LOW` with one or when the goal is unreachable. The months remaining are capped at 1,200, beyond which the date is reported as unreachable.
- **Output:** `{ "estimated_date", "monthly_avg", "months_remaining", "confidence", "error" }`, all optional. In v1 some outcomes are sentinels: `estimated_date` is `"COMPLETED"` for a goal already reached, and `"NEVER (Too slow or negative)"` with `months_remaining` 9999 for an unreachable one; `confidence` carries a reason, such as `"LOW (Incomplete history)"`. The v2 outcomes replace them (D-49, D-108).
- **v2:** amounts in integer cents (`target_amount`, `current_amount`, `monthly_avg`, D-59); the input is every transaction of the goal's account except its starting balance, from the last 12 months, and `current_amount` is the account's balance at today; a goal already reached is answered by the core without calling the service, and more than 1,200 months is unreachable (D-108, [goals flow](../flows/goals.md#projection)).

### `POST /process` (v1 only, no caller)

The core no longer calls it: its only caller, the v1 upload, was retired in #148 (D-125). D-117 had the core and Python drop it together in #93; D-125 moves the core's side earlier, because the upload went with the v1 modules. The endpoint stays in `backend-science` until #93 removes it with `processor.py` and `rules.py`. It cleans and categorises raw import rows: dates (including Excel serial dates), amounts, and a category from a static dictionary on the bank's category label.

- **Input:** a list of `{ "importBatchId", "originalLine", "date", "operation", "details", "account", "amount", "category" }`, all strings except `originalLine`.
- **Output:** a list of `ProcessedTransaction`: `{ "id", "date" (ISO), "operation", "details", "account", "amount" (Decimal), "category", "subCategory" }`.
- **Retired in v2:** parsing, mapping and categorisation move to the core ([ADR-0005](../adr/0005-python-science-service-rest.md)); the endpoint disappears with #93.

## Types

In v2 every amount is an integer number of cents in both directions, an `int` in Python (D-59, [ADR-0009](../adr/0009-money-in-integer-cents.md), [data model § Conventions](../domain/data-model.md#conventions)).

**v1:** Python serialises `Decimal` values as JSON strings, while the core's DTOs type them as `number`. Callers must parse them as decimals, not trust the declared type.

## Failure handling

Every call from the core to Python goes through the same path in `ScienceService` (issue #85).

**Timeout.** `SCIENCE_TIMEOUT_MS` bounds the whole call: every attempt, and the backoff between them. When it runs out the call fails, even in the middle of a retry, and is **not** retried, so a call fails after roughly `SCIENCE_TIMEOUT_MS` at most (#98).

**Retry.** Both endpoints the core calls (`/forecast`, `/goals/projection`) are stateless computations, so repeating a call is safe. Only transient failures are retried, up to `SCIENCE_RETRY_COUNT` times, with exponential backoff (200 ms, 400 ms, …), and only while the timeout of the call has not run out:

| Failure | Retried |
| --- | --- |
| Network error (connection refused or reset, DNS failure) | Yes |
| Response `502`, `503`, `504` | Yes |
| Timeout | No |
| Any other `4xx` or `5xx` response (for example `422` validation, `500` crash) | No |

**Errors.** When the last attempt fails, the call becomes an HTTP error. Bodies follow the format of the global exception filter; the `error` field carries a stable code:

| Cause | Status from the core | `error` |
| --- | --- | --- |
| Timeout | `504 Gateway Timeout` | `SCIENCE_TIMEOUT` |
| Service unreachable (network error after the retries) | `503 Service Unavailable` | `SCIENCE_UNAVAILABLE` |
| Service answered with an error (any status, including `502` / `503` / `504` after the retries) | `502 Bad Gateway` | `SCIENCE_BAD_RESPONSE` |

Example, the v1 route `GET /api/v1/analytics/forecast` (retired in #148) with the Python service stopped:

```json
{
  "statusCode": 503,
  "timestamp": "2026-10-15T13:00:00.000Z",
  "path": "/api/v1/analytics/forecast",
  "message": "Science service unreachable on /forecast: ECONNREFUSED",
  "error": "SCIENCE_UNAVAILABLE"
}
```

**Per endpoint:**

- **Forecast** and **goal projection**: `ScienceService.getForecast` and `getGoalProjection` fail with the errors above; a failure of the call is never returned as `200 {error}`. The core has no route that calls them until M5 rebuilds them; the end-to-end tests of this mapping come back with #96, and the unit tests of `ScienceService` cover it meanwhile.
- **"No result" outcomes are not failures yet.** When the history is too short, the dates are invalid or the goal cannot be reached, Python answers `200` with `{ "error": "..." }` and the core passes it through unchanged. The same holds for the forecast when the database has no transactions in the period (`{ "error": "No data available in DB for forecast" }`, without calling Python; a v1 behaviour, as its route is retired).

**Planned:**

- **"No result" outcomes, D-49** (implemented with #96 or the forecast and goals issues):
  - insufficient history → `422` with `error: "INSUFFICIENT_DATA"`, in the global error format; the core translates it, because with the mapping above a 4xx from Python would become 502;
  - a goal that cannot be reached at the current pace → `200` with an explicit outcome (for example `status: "UNREACHABLE_AT_CURRENT_PACE"`, projection fields `null`): it is information for the user, not an error;
  - "No valid dates in data" → an internal error (502), since the core always sends ISO dates.
- **`ScienceClient`, issue #96 (D-21):** an interface that hides the transport and adds a circuit breaker to the timeout and retry above. When Python is unavailable, features that depend on it degrade (no forecast, no suggestion) and everything else keeps working.

## Post-MVP proposal: forecast split

Issue #77 (Backlog) proposes replacing the single `/forecast` with two endpoints, called in parallel by the core:

- **`POST /forecast/trend`:** linear regression on monthly totals already aggregated by the core (`{ "monthly_totals": [{ "date": "YYYY-MM", "total" }], "months_to_predict" }`), about 12–24 objects instead of thousands of transactions.
- **`POST /forecast/recurrence`:** fixed and variable recurring expenses from a minimal transaction history (date, amount, details, category), adjusted by the user's subscriptions: an active subscription overrides the statistical guess; a paused one removes its matching history.
- The core combines the two; if the trend predicts total spending below the fixed costs, the variable part is clamped to 0.

Who suppresses paused subscriptions is still open ([product/open-questions.md](../product/open-questions.md#who-suppresses-paused-subscriptions-in-the-forecast)).
