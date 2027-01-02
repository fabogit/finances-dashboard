---
description: Check the security of what a pull request or a milestone adds, by attacking it and reporting the answers.
---

# Security review

When it runs, and why, is in the [roadmap § Security check](../../documents/product/roadmap.md#security-check) (D-157). In short:

| Moment | What to do |
| --- | --- |
| A milestone opens | List the surfaces it adds: routes, files, text of the user that is executed, services, origins, secrets. Each becomes an acceptance criterion of the issue that builds it. Create the security issue of the milestone, and check that the weekly job still runs (D4) |
| A pull request | Only the checks that concern what it adds ([below](#which-checks-in-a-pull-request)) |
| A milestone ends | Every check, on `main`, and the attacks on the surfaces listed in the security issue |

## Rules

- **A defence is valid only after an attack on it.** Report the command and the real answer, not a tick. Reading the code is not a check, except where [this page says so](#what-no-command-proves).
- **Only generated data, only this machine.** No request to another host, except the registries of packages and advisories (D1, D2) and this repository on GitHub (C1, C3, D4).
- **Every check has an outcome:** passed, with the answer; failed; or does not apply, with the reason. A search that finds nothing passes only if it also finds its control example.
- **A gap** follows [roadmap § Work that emerges](../../documents/product/roadmap.md#work-that-emerges). In public (issue, comment, pull request) goes the problem and the fix, never the steps to exploit it: those go to the maintainer.
- **An accepted risk** goes in [roadmap § Open risks](../../documents/product/roadmap.md#open-risks) with its reason, what reopens it and the milestone that looks at it again.

## Which checks in a pull request

| The pull request adds or changes | Checks |
| --- | --- |
| A route | All of A, B1; F2 if it returns text of the user |
| A raw query | A3, A7 |
| A dependency | D1, D2 |
| An environment variable | C2 |
| An error or a log line | A6, B1 |
| A fixture or an example | B2 |
| A Compose file; a file under `.github/` | E1; D3 |
| `backend-science/`; `client-preview/` | F1; F2 |

The Definition of Done asks for the first four rows; the others hold when the pull request touches them. A1 to B1 and F2 take a few seconds once the services are up: run them all rather than choose.

## Prepare

From the root of the repository, in bash. It needs Docker, `backend-core/.env.test` and `.env.compose` ([setup.md](../../documents/development/setup.md#environment-files)), and the dependencies of `backend-core/` and `backend-science/` installed. It uses the container of the end-to-end tests: `docker ps` must not show `fn-postgres-test`, and no end-to-end run may start until [Clean up](#clean-up).

First the helpers, in a file, so that every block below works in a new shell too:

```bash
mkdir -p /tmp/security-review && cat > /tmp/security-review/env.sh <<'EOF'
T=/tmp/security-review            # logs and temporary files
B=http://localhost:3999           # the core
S=http://localhost:8999           # the science service
JSON='Content-Type: application/json'
NO_ID=00000000-0000-4000-8000-000000000000
ME=$(sed -n 's/^FIXED_USER_ID=//p' backend-core/.env.test | tr -d '"')   # the user every request runs as
eval "$(fnm env --use-on-cd --shell bash)"

sql() { docker exec fn-postgres-test psql -U test_user -d finance_test_db -Atc "$1"; }
# A fingerprint of every row of every table; if the dump fails, one that never matches.
rows() { docker exec fn-postgres-test pg_dump -U test_user --data-only finance_test_db > $T/rows.sql 2> $T/rows.err &&
  grep -v '^.\(un\)\?restrict' $T/rows.sql | md5sum || date +%N; }
# "METHOD path body|- parameter,parameter" of every route, from the OpenAPI document.
routes() { curl -s $B/docs-json | python3 -c '
import json, sys
for path, methods in json.load(sys.stdin)["paths"].items():
    for method, op in methods.items():
        query = [p["name"] for p in op.get("parameters", []) if p["in"] == "query"]
        print(method.upper(), path, "body" if "requestBody" in op else "-", ",".join(query))'; }
# The path of a route with an id in place of its parameters.
with_id() { sed -E "s/\{[^}]+\}/$2/g" <<< "$1"; }
# A body the route accepts, so that only the id in the path is wrong. A new route adds its own.
valid_body() {
  case $1 in
    */balance-adjustments*) echo '{"balance":12345}' ;;
    */categories/*/deletion* | */category-groups/*/deletion*) echo "{\"targetCategoryId\":\"$NO_ID\"}" ;;
    */payees/*/merge*) echo "{\"targetPayeeId\":\"$NO_ID\"}" ;;
    */rules/*/move) echo '{"beforeRuleId":null}' ;;
    *) echo '{}' ;;
  esac
}
status() { curl -s -m 20 -o /dev/null -w '%{http_code}' "$@"; }
# The history of the repository, without the sign that starts each line of a diff.
history_text() { git log --all -p --no-textconv --no-color | sed 's/^[+ -]//' > "$1"; wc -l < "$1"; }
EOF
```

Then the database with the `edge` profile, which has a second user, and the two services on loopback, with the log of production. It stops at the first step that fails, since a check against an old core, or an empty database, passes for the wrong reason:

```bash
. /tmp/security-review/env.sh
ss -ltn | grep -E ':(3997|3998|3999|5433|8999) ' && echo 'STOP: a port is in use' && exit 1
(cd backend-core && pnpm run db:test:up && pnpm run db:test:push && pnpm exec nest build &&
  pnpm exec dotenv-cli -e .env.test -- node dist/seed/main.js edge) || { echo 'STOP: no database'; exit 1; }
(cd backend-core && set -a && . ./.env.test && set +a &&
  NODE_ENV=production HOST=127.0.0.1 PORT=3999 exec node dist/main.js) > $T/core.log 2>&1 & echo $! > $T/core.pid
(cd backend-science && PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=src exec .venv/bin/uvicorn src.main:app \
  --host 127.0.0.1 --port 8999) > $T/science.log 2>&1 & echo $! > $T/science.pid
for url in $B/docs-json $S/health; do
  for _ in $(seq 60); do curl -sf -o /dev/null $url && echo "$url is up" && break; sleep 0.5; done
done
kill -0 "$(cat $T/core.pid)" "$(cat $T/science.pid)" || echo 'STOP: a service has died, read its log'
echo "routes in the document: $(routes | wc -l), served: $(grep -c 'Mapped {' $T/core.log)"
```

The two numbers must be equal: the checks take the routes from the OpenAPI document, and a route left out of it is not checked.

## A. API

### A1. Other sites

Every route that writes refuses the page of another site, and no answer lets one read it (D-148, D-156). Three kinds of page: of another site, of another port of this machine, and in a browser that sends `Origin` alone.

```bash
. /tmp/security-review/env.sh
before=$(rows)
for site in 'Sec-Fetch-Site: cross-site' 'Sec-Fetch-Site: same-site' 'X-Only: Origin'; do
  echo "$site:" $(routes | grep -v '^GET ' | while read -r method path _; do
    status -X "$method" -H 'Origin: https://other.example' -H "$site" "$B$(with_id "$path" $NO_ID)"; echo
  done | sort | uniq -c)
done
echo "CORS headers: $(curl -s -D - -o /dev/null -H 'Origin: https://other.example' $B/api/v1/accounts | grep -ciE '^access-control')"
[ "$before" = "$(rows)" ] && echo 'rows unchanged' || echo 'ROWS CHANGED'
```

Expected: only `403`, one for each route that writes, three times; 0 CORS headers; rows unchanged.

### A2. Unknown hosts

The API, Swagger and the static files answer only to a known name.

```bash
. /tmp/security-review/env.sh
for host in evil.example localhost.evil.example evil.example:3999 127.0.0.1.evil.example; do
  echo "$host:" $({ routes; printf 'GET %s\n' / /docs /docs-json /index.html /some/page; } | while read -r method path _; do
    status -X "$method" -H "Host: $host" -H 'X-Forwarded-Host: localhost' "$B$(with_id "$path" $NO_ID)"; echo
  done | sort | uniq -c)
done
```

Expected: only `403`, one for each route and page, for every host.

### A3. Another user's rows

Every route with an id in its path gets the id of a row of the second user.

```bash
. /tmp/security-review/env.sh
other() { sql "select id from \"$1\" where \"userId\" <> '$ME' limit 1"; }
account=$(other Account) category=$(other Category) group=$(other CategoryGroup) transaction=$(other Transaction) payee=$(other Payee) rule=$(other Rule) template=$(other ImportTemplate)
[ "$account" ] && [ "$category" ] && [ "$group" ] && [ "$transaction" ] && [ "$payee" ] && [ "$rule" ] && [ "$template" ] || { echo 'STOP: no second user'; exit 1; }
before=$(rows)
routes | grep '{' | while read -r method path _; do
  case $path in   # a new area adds its row here and above
    */accounts/*) id=$account ;; */categories/*) id=$category ;;
    */category-groups/*) id=$group ;; */transactions/*) id=$transaction ;;
    */payees/*) id=$payee ;; */rules/*) id=$rule ;;
    */import-templates/*) id=$template ;;
    *) echo "NO ROW FOR $method $path"; continue ;;
  esac
  answer=$(curl -s -m 20 -w ' %{http_code}' -X "$method" -H "$JSON" -d "$(valid_body "$path")" "$B$(with_id "$path" "$id")")
  echo "${answer##* } $(grep -oE '"error":"[^"]*"' <<< "$answer") $method $path"
done | sort
[ "$before" = "$(rows)" ] && echo 'rows unchanged' || echo 'ROWS CHANGED'
```

Expected: only `404`, each with the code of its area (`ACCOUNT_NOT_FOUND`, …); rows unchanged. A `400` is not a pass: the body was refused before the id was looked at, and the route needs its own in `valid_body`. A `404` with `Not Found` is not one either: the request reached no route.

The loop does not cover an id inside a body or a filter, nor what a list or a sum returns. The isolation tests do ([The tests that stay](#the-tests-that-stay)): a new route or raw query adds its case to them, and it must fail when the filter on `userId` is taken out of the code. Try it once, and report the failure.

### A4. Malformed input

```bash
. /tmp/security-review/env.sh
account=$(sql "select id from \"Account\" where \"userId\" = '$ME' limit 1")
echo "id in the path:" $(routes | grep '{' | while read -r method path _; do
  status -X "$method" -H "$JSON" -d "$(valid_body "$path")" "$B$(with_id "$path" not-an-id)"; echo; done | sort | uniq -c)
for body in '[]' '"text"' '{bad' '{"__proto__":{"y":1}}'; do
  echo "$body:" $(routes | while read -r method path kind _; do
    [ "$kind" = body ] && status -X "$method" -H "$JSON" -d "$body" "$B$(with_id "$path" "$account")" && echo; done | sort | uniq -c)
done
routes | while read -r method path _ query; do
  for name in ${query//,/ }; do for value in x %00 "%27%20or%201=1"; do
    echo "$(status "$B$(with_id "$path" "$account")?$name=$value") $path?$name=$value"; done; done; done
# One field at a time, in a body that is otherwise valid: the first line is the control.
for name in 'Probe' 'a\u0000b'; do for amount in 0 1e999 0.5 '"1"' 99999999999; do
  echo "$(status -H "$JSON" -d "{\"name\":\"$name\",\"type\":\"CHECKING\",\"isOnBudget\":true,\"startingBalance\":{\"amount\":$amount,\"date\":\"2026-01-01\"}}" \
    $B/api/v1/accounts) name $name, amount $amount"; done; done
```

Expected: `201` for the control (`Probe`, `0`), `400` everywhere else. A `500` is a failure. A new field of text, of a number or of a date repeats the last loop on its own route: a NUL, a value out of range, the wrong type.

### A5. Limits

```bash
. /tmp/security-review/env.sh
{ printf '{"name":"'; head -c 300000 /dev/zero | tr '\0' x; printf '"}'; } > $T/big.json
for size in 'X-Declared: yes' 'Transfer-Encoding: chunked'; do
  echo "$size:" $(routes | while read -r method path kind _; do
    [ "$kind" = body ] && status -X "$method" -H "$JSON" -H "$size" --data-binary @$T/big.json "$B$(with_id "$path" $NO_ID)" && echo
  done | sort | uniq -c)
done
# A route that takes a file has the limit of UPLOAD_MAX_BYTES too: 5 MiB, and here 6.
head -c 6291456 /dev/zero > $T/big.csv
for size in 'X-Declared: yes' 'Transfer-Encoding: chunked'; do
  echo "a file, $size: $(status -H "$size" -F "file=@$T/big.csv" -F "accountId=$NO_ID" $B/api/v1/imports/preview)"
done
```

Expected: only `413`, one for each route with a body, also when the request does not declare its size; for the file, `413`, then `411`. A route with another limit of its own (a list) gets the same two requests, just over that limit.

For a query whose cost grows with the data or with a value of the user, seed again with `--months 60` in [Prepare](#prepare) and report the time (`curl -w '%{time_total}'`) for the largest input the schema accepts, with the number of rows.

### A6. Errors

The database refuses a row for a reason the code does not expect; then a second core runs with no database.

```bash
. /tmp/security-review/env.sh
sql "alter table \"Account\" add constraint probe check (name <> 'Zanzibar holidays')" > /dev/null
curl -s -H "$JSON" -d '{"name":"Zanzibar holidays","type":"CHECKING","isOnBudget":true,"startingBalance":{"amount":98765,"date":"2026-01-01"}}' $B/api/v1/accounts; echo
sql 'alter table "Account" drop constraint probe' > /dev/null
(cd backend-core && NODE_ENV=production HOST=127.0.0.1 PORT=3998 DATABASE_URL='postgresql://user:hunter2@127.0.0.1:1/none' \
  FIXED_USER_ID=3f2b8c1a-6d4e-4b7a-9c05-1e8f7a2d5b90 exec node dist/main.js) > $T/no-database.log 2>&1 & pid=$!
for _ in $(seq 60); do curl -s -o /dev/null http://localhost:3998/docs-json && break; sleep 0.5; done
curl -s http://localhost:3998/api/v1/accounts; echo
kill $pid
echo "password in the log: $(grep -c hunter2 $T/no-database.log)"
```

Expected: twice `500` with `INTERNAL_ERROR` and nothing about the database, its host or the row; the password `0` times in the log.

### A7. Raw SQL

The extension of the client refuses `$queryRawUnsafe`, not a string put into a template with `Prisma.raw`.

```bash
. /tmp/security-review/env.sh
git grep -nE 'Prisma\.raw\(|\$(query|execute)Raw' -- 'backend-core/src/*.ts' ':!*.spec.ts' | grep -vE ':[0-9]+: *(\*|//)'
for text in a "' or 1=1 --" "%" "_" "\\\\"; do
  echo "$text: $(curl -s -H "$JSON" -d "{\"text\":\"$text\"}" $B/api/v1/transactions/search | python3 -c 'import json, sys; print(len(json.load(sys.stdin).get("items", ["no items"])))') found"
done
```

Expected: no `Prisma.raw(`, and `…Unsafe` only in `prisma.extension.ts`, which refuses it; `a`, the control, finds rows; the other four are searched as text, so they find only rows that contain them (0 in `edge`). Read every other line of the list: each value is a `${…}` of the template, and `userId` is filtered on every table the query touches.

## B. Personal data

### B1. The log

Run it after A1–A7, on the same core: it searches what they made the core write. It adds three errors whose answers name a row or its balance, a search, an amount, and a bank file with a name above its header row, which one mapping reads and another does not.

```bash
. /tmp/security-review/env.sh
closed=$(sql "select id from \"Account\" where \"closedAt\" is not null and \"userId\" = '$ME' limit 1")
saving=$(sql "select \"accountId\" from \"SavingsGoal\" where \"userId\" = '$ME' limit 1")
open=$(sql "select id from \"Account\" where \"closedAt\" is null and \"userId\" = '$ME' order by id limit 1")
status -H "$JSON" -d "{\"accountId\":\"$closed\",\"date\":\"2026-02-01\",\"amount\":-100}" $B/api/v1/transactions; echo ' closed account'
status -X DELETE $B/api/v1/accounts/$saving; echo ' account of a goal'
balance=$(curl -s $B/api/v1/accounts/$open/balance | grep -oE '"balance":-?[0-9]+' | tr -dc 0-9)
status -H "$JSON" -d '{}' $B/api/v1/accounts/$open/close; echo " close with a balance of $balance"
status -H "$JSON" -d '{"text":"Quetzalcoatl clinic"}' $B/api/v1/transactions/search; echo ' search'
status -H "$JSON" -d "{\"accountId\":\"$open\",\"date\":\"2026-02-01\",\"amount\":-76543210,\"notes\":\"Zanzibar holidays\"}" $B/api/v1/transactions; echo ' transaction'
printf 'Zanzibar holidays\nDate;Text;Amount\n01/02/2026;Quetzalcoatl clinic;-765432,10\n' > $T/bank.csv
for column in Amount Importo; do
  status -F "file=@$T/bank.csv" -F "accountId=$open" --form-string "mapping={\"columns\":{\"hasHeader\":true,\"fields\":{\"date\":\"Date\",\"description\":\"Text\",\"amount\":\"$column\"}},\"delimiter\":\";\",\"dateFormat\":\"DD/MM/YYYY\",\"decimalSeparator\":\",\",\"signConvention\":\"SIGNED\"}" $B/api/v1/imports/preview; echo " bank file, $column"
done
# Every text of the user in every table: a new column is in it by itself.
{ printf '%s\n' 'Zanzibar holidays' 'Quetzalcoatl clinic' 76543210 "$balance"
  sql "select format(case data_type when 'ARRAY' then 'select distinct unnest(%I) from %I'
    when 'jsonb' then 'select distinct v #>> ''{}'' from (select jsonb_path_query(%I, ''strict \$.**'') v from %I) t where jsonb_typeof(v) = ''string''' else 'select distinct %I from %I' end, column_name, table_name)
    from information_schema.columns where table_schema = 'public' and (data_type in ('text', 'jsonb') or udt_name = '_text')
    and column_name !~ '(Key|Id|Hash|Format|Separator|timeZone|currency|delimiter)\$'" | while read -r query; do sql "$query"; done
} | grep . | sort -u > $T/values.txt
echo "queries logged: $(grep -c 'Query:' $T/core.log), values searched: $(wc -l < $T/values.txt)"
grep -nwFf $T/values.txt $T/core.log | cut -c1-200
```

Expected: `409`, `409`, `422`, `200`, `201`, then `200` and `422` for the bank file; a balance other than 0; more than 0 queries and values; then no line: the log of an error has no message (D-171).

### B2. The repository

No real bank data in the whole history, since the repository is public.

```bash
. /tmp/security-review/env.sh
echo "lines of history: $(history_text $T/history-b2.txt)"
# The control examples are put together here, so that this page does not match itself.
{ printf '+IT60X%s\n' 0542811101000000123456; printf '+IT60 X054 %s\n' '2811 1010 0000 0123 456'
  printf '+DE89 3704 %s\n' '0044 0532 0130 00'; printf ' RSSMRA%s\n' 85T10A562S; printf -- '-4111 1111 %s\n' '1111 1111'; } |
  sed 's/^[+ -]//' > $T/personal.txt
personal='(^|[^A-Za-z0-9.+/=_-])([A-Z]{2}[0-9]{2}( ?[A-Z0-9]{4}){2,7}( ?[A-Z0-9]{1,3})?|[A-Z]{6}[0-9]{2}[A-EHLMPRST][0-9]{2}[A-Z][0-9]{3}[A-Z]|[3-6][0-9]{3}([ -]?[0-9]{4}){3})([^A-Za-z0-9]|$)'
echo "control: $(grep -acE "$personal" $T/personal.txt) of 5"
grep -aoE "$personal" $T/history-b2.txt | sort | uniq -c
git log --all --no-renames --diff-filter=A --name-only --format= | sort -u | grep -iE '\.(csv|xlsx?|ofx|qif|sql|dump|db)$'
```

Expected: 5 of 5 (three IBANs, an Italian tax code, a card number); no match in the history; in the list of files, only invented fixtures and old migrations. Open every file that is new since the last tag.

## C. Secrets and settings

### C1. Secrets

GitHub blocks a push that contains a known kind of secret (C3), so no pull request runs it by hand.

```bash
. /tmp/security-review/env.sh
echo "lines of history: $(history_text $T/history-c1.txt)"
{ printf 'AKIA%s\n' ABCDEFGHIJKLMNOP; printf 'ghp_%s\n' abcdefghijklmnopqrstuvwxyz0123456789
  printf -- '-----BEGIN RSA %s-----\n' 'PRIVATE KEY'; } > $T/secrets.txt
secret='AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{40}|xox[abp]-[A-Za-z0-9-]{10}|sk-[A-Za-z0-9_-]{32}|npm_[A-Za-z0-9]{36}|-----BEGIN [A-Z ]*PRIVATE KEY-----'
echo "control: $(grep -acE -- "$secret" $T/secrets.txt) of 3"
grep -aoE -- "$secret" $T/history-c1.txt | cut -c1-12 | sort | uniq -c
grep -aoE '[a-z]+://[^ :/@"]+:[^ @"$/{]+@[^ /"]+' $T/history-c1.txt | sort | uniq -c
git log --all --no-renames --diff-filter=A --name-only --format= | sort -u | grep -E '(^|/)\.env|\.(pem|key|p12|pfx)$'
gh api repos/{owner}/{repo}/secret-scanning/alerts --jq 'length'
```

Expected: 3 of 3; no secret; only connection strings with invented passwords, on this machine; only `.env*_example` and `.envrc`; `0` alerts.

### C2. Environment variables

Put the new variable and a wrong value in the first line.

```bash
. /tmp/security-review/env.sh
name=CORS_ORIGIN wrong='http://wrong.example/path'
start() { (cd backend-core && set -a && . ./.env.test && set +a && exec env "$@" NODE_ENV=production PORT=3997 timeout 8 node dist/main.js) > $T/variable.log 2>&1; echo "exit $?"; }
start HOST=127.0.0.1 "$name=$wrong"
echo "names it: $(grep -c "$name" $T/variable.log), prints the value: $(grep -cF "$wrong" $T/variable.log)"
start -u "$name" HOST=127.0.0.1; grep -iE 'error|running on' $T/variable.log | cut -c1-200
git ls-files | grep '_example$' | xargs grep -nE '(PASSWORD|SECRET|TOKEN|KEY|URL)[A-Z_]*='
```

Expected with a wrong value: exit `1`, the variable named, its value printed `0` times. Left out: exit `124` (it was running until the time limit) with the closed choice as its default, or exit `1` if it is required. Say in the report what the default opens: read its line in `env.schema.ts`. In the example files, only invented values.

### C3. Settings of the repository

It reads the settings and changes none.

```bash
gh api repos/{owner}/{repo} --jq '.security_and_analysis | map_values(.status)'
gh api repos/{owner}/{repo}/actions/permissions/workflow
for id in $(gh api repos/{owner}/{repo}/rulesets --jq '.[].id'); do
  gh api repos/{owner}/{repo}/rulesets/$id --jq '{name, enforcement, bypass: .bypass_actors, rules: [.rules[].type], checks: [.rules[].parameters.required_status_checks[]?.context]}'
done
```

Expected: `secret_scanning` and its push protection `enabled`, `dependabot_security_updates` `disabled` (D-39, D-157); the token of the workflows `read`; the ruleset of `main` `active`, with no bypass, and the required checks of [testing § CI](../../documents/development/testing.md#ci).

## D. Dependencies and CI

### D1. Known vulnerabilities

```bash
. /tmp/security-review/env.sh
for side in backend-core client-preview; do
  (cd $side && echo "== $side, production" && pnpm audit --prod; echo "exit $?"; echo "== $side, all" && pnpm audit; echo "exit $?")
done
(cd backend-science && uv export --frozen --no-emit-project -q -o /tmp/security-review/requirements.txt &&
  uvx pip-audit@2.10.1 -r /tmp/security-review/requirements.txt --disable-pip; echo "exit $?")
grep -nEA20 '^audit' backend-core/pnpm-workspace.yaml client-preview/pnpm-workspace.yaml || echo 'no accepted advisory'
```

Expected: no advisory in production and in Python. One in a development tool of npm is updated in the review of the milestone, or at once if it is critical. The CLI of `prisma` counts as a development tool, but `fn-core` runs it when it starts: read its advisories as if they were in production.

`.github/workflows/dependency-audit.yaml` asks the same every Monday, and by hand with `gh workflow run dependency-audit.yaml`. It fails for any advisory in production or in Python and for a critical one in a development tool of npm, the rule of [roadmap § Security check](../../documents/product/roadmap.md#security-check); the others are only in its summary, so a green job is not an empty list. An exception written as below holds for the job too.

**An advisory with no fix** can be accepted, one at a time and by its id, only when no fixed version can be installed and the vulnerability does not reach us. The maintainer decides, in a pull request that writes the id with a comment in `audit.ignore` of the side's `pnpm-workspace.yaml` ([pnpm](https://pnpm.io/cli/audit#auditignore)), or passes `--ignore-vuln <id>` to `pip-audit` in the job and in the command above, and adds the risk to the open risks. Never `--ignore-unfixable`, which accepts everything that has no fix. Neither tool lets an exception expire or says that a fix came out: this check reads every exception again.

### D2. New dependencies

In a pull request replace the tag with `origin/main`.

```bash
since=$(git describe --tags --abbrev=0)
git diff "$since" -- '*package.json' '*pnpm-workspace.yaml' '*pyproject.toml'
git diff "$since" -- '*Dockerfile' '*.yaml' '*.yml' | grep -E '^[+-].*(FROM|image:|--from=)'
```

No output means no change. For each new one, answer in the report: is it needed, is it maintained (last release, open advisories), does it run a script when it is installed (`allowBuilds`)? The command finds them, the answers are read.

### D3. Workflows of GitHub

```bash
grep -nHE 'uses:|secrets|pull_request_target|workflow_run|issue_comment|\$\{\{ *(github\.event|github\.head_ref|inputs)' .github/workflows/*
grep -nHE -A5 'permissions:' .github/workflows/*
```

Expected: no secret; none of the three triggers, which run with the rights of the repository on the text of others; no text of an event inside a script; no permission wider than `contents: read` (with none written, the default of C3). For each `uses:`, a known owner and at least a version tag: a tag can be moved by its owner, a commit cannot.

### D4. The weekly job

GitHub [turns off](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/disable-and-enable-workflows) the schedules of a public repository after 60 days without activity, and a job that no longer runs never fails. When a milestone opens and when it ends:

```bash
gh workflow list --all
gh run list --workflow dependency-audit.yaml --limit 5 --json createdAt,event,conclusion,url --jq '.[] | "\(.createdAt) \(.event) \(.conclusion) \(.url)"'
```

Expected: `Dependency audit` is `active`, and its last `schedule` run is at most eight days old. If it is `disabled_inactivity`, turn it on with `gh workflow enable dependency-audit.yaml` and start it by hand. A run that failed is read, not only counted: an advisory, or a registry that did not answer.

The notice of a failed scheduled run goes to whoever last changed its `cron` line, or turned the workflow on again, if their [notifications](https://docs.github.com/en/actions/concepts/workflows-and-actions/notifications-for-workflow-runs) for Actions are on.

## E. Containers and network

### E1. Published ports

```bash
for file in docker-compose.yaml docker-compose.test.yml; do
  docker compose --env-file .env.compose -f $file --profile '*' config --format json | python3 -c '
import json, sys
for name, service in json.load(sys.stdin)["services"].items():
    if service.get("network_mode") == "host": print(name, "NETWORK OF THE HOST")
    for port in service.get("ports", []):
        print(name, port.get("host_ip", "EVERY INTERFACE"), port["published"])'
done
```

Expected: only `127.0.0.1`.

## F. Science service and client

### F1. Science service

```bash
. /tmp/security-review/env.sh
payload() { python3 -c '
import json, sys
print(json.dumps({"target_amount": "1000", "current_amount": "0", "transactions": [
    {"id": str(i), "date": f"2026-{i % 12 + 1:02d}-{i % 28 + 1:02d}", "operation": "o", "details": "Zanzibar holidays",
     "account": "a", "amount": sys.argv[1], "category": "c"} for i in range(int(sys.argv[2]))]}))' "$@"; }
for route in forecast goals/projection; do
  for input in '10 40' 'NaN 40' '1e308 40' '10 100000'; do
    result=$(payload $input | curl -s -m 60 -o $T/answer.json -w '%{http_code} %{time_total}s' -H "$JSON" --data-binary @- $S/$route)
    echo "$route $input: $result $(head -c 120 $T/answer.json)"
  done
done
echo "values in the log: $(grep -c Zanzibar $T/science.log)"
```

The two numbers are the amount and how many transactions. Expected: `200` or `422`, never the text of an exception, unless it is still the accepted risk in the [open risks](../../documents/product/roadmap.md#open-risks); `0` values in the log.

### F2. Text of the user in a page

```bash
. /tmp/security-review/env.sh
curl -s -D - -H "$JSON" -d "{\"name\":\"<script>alert($RANDOM)</script>\",\"isIncome\":false}" $B/api/v1/category-groups |
  grep -iE '^(content-type|x-content-type-options)|<script>'
curl -s -D - -o /dev/null $B/ | grep -iE '^(content-security-policy|x-frame-options)'
grep -rnE 'innerHTML|outerHTML|insertAdjacentHTML|bypassSecurityTrust|document\.write|eval\(|localStorage|sessionStorage|indexedDB' \
  client-preview/src backend-core/src/public
echo "exit $? (1: nothing found, 2: a folder is missing)"
```

Expected: the text unchanged, as `application/json` with `nosniff`; both headers; exit `1`, or a use explained in the report.

## G. Without the list

Only at the end of a milestone. An agent that has not read this page gets the diff since the last tag, the running services and the text of [Rules](#rules) in its prompt, and looks for what the list does not name. What it finds that could come back becomes a check here.

## The tests that stay

The checks above attack what runs; these tests stop a regression in every pull request. They empty the test database, so run them after the checks, with the core stopped ([Clean up](#clean-up)):

```bash
. /tmp/security-review/env.sh
kill "$(cat $T/core.pid)"; (cd backend-core && pnpm run test:e2e cross-site allowed-hosts query-log error-log isolation http-body)
```

At the end of a milestone, check that they cover its routes: `git diff --stat "$(git describe --tags --abbrev=0)" -- 'backend-core/test/*isolation*'` names a file for each new area.

## What no command proves

Say in the report who read it and what they looked at:

- a raw query filters `userId` on every table it touches (A7): the isolation tests cover only the cases someone wrote;
- a value that A1–B1 did not send never reaches the log;
- a dependency is needed and maintained (D2);
- the seed, the fixtures, the examples and the screenshots are invented: B2 finds only the shapes it knows;
- the maintainer receives the notifications of GitHub: the setting is personal, no token of the repository reads it.

## From M6

They have no object before the client and the images to publish: images that run with no root user and no watch, a scan of their system packages, a Content-Security-Policy without `unsafe-inline` and `unsafe-eval`, a private channel to report a vulnerability, a backup restored once. The security issue of M6 turns each into a check here.

## Clean up

```bash
. /tmp/security-review/env.sh
kill "$(cat $T/core.pid)" "$(cat $T/science.pid)" 2> /dev/null
(cd backend-core && pnpm run db:test:down)
rm -r /tmp/security-review
```
