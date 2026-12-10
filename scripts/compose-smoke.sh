#!/usr/bin/env bash
# Smoke test of the development stack: builds and starts docker-compose.yaml,
# waits for the core and science to answer, then checks what the core serves
# (static files, the single-page fallback, Swagger) and science's /health.
#
# Run from anywhere: it moves to the repository root. It leaves the stack up;
# stopping it is up to the caller (CI: `down -v`, a throwaway runner; locally:
# `docker compose --env-file .env.compose down`, without `-v`). On a failure it
# prints the state and the logs of the containers first.
#
# Reads .env.compose (ENV_FILE overrides it) and waits up to SMOKE_TIMEOUT
# seconds (default 240) for the core, which applies the schema and compiles
# before it listens. fn-core has no healthcheck yet (#96), so it polls.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

env_file="${ENV_FILE:-.env.compose}"
timeout="${SMOKE_TIMEOUT:-240}"

if [[ ! -f "$env_file" ]]; then
  echo "$env_file not found: cp .env.compose_example $env_file" >&2
  exit 2
fi

compose() { docker compose --env-file "$env_file" "$@"; }

body_file="$(mktemp)"
home_file="$(mktemp)"

on_exit() {
  local status=$?
  rm -f "$body_file" "$home_file"
  if [[ $status -ne 0 ]]; then
    echo "::group::compose ps -a"
    compose ps -a || true
    echo "::endgroup::"
    echo "::group::compose logs"
    compose logs --no-color --tail=200 || true
    echo "::endgroup::"
  fi
}
trap on_exit EXIT

# GET <url>: body in $body_file, content type in $content_type; fails on a
# connection error, a timeout or an HTTP status of 400 or more.
get() {
  content_type="$(curl -fsS --max-time 10 -o "$body_file" -w '%{content_type}' "$1")"
}

is_html() { [[ "$content_type" == text/html* ]]; }

# expect <what> <condition...>: names the check, fails with the name
expect() {
  local what="$1"
  shift
  if "$@"; then
    echo "ok   $what"
  else
    echo "FAIL $what" >&2
    exit 1
  fi
}

compose up -d --build

core="http://$(compose port backend-core 3000)"
science="http://$(compose port backend-science 8000)"

deadline=$((SECONDS + timeout))
for url in "$core/docs" "$science/health"; do
  until curl -fsS --max-time 5 -o /dev/null "$url" 2> /dev/null; do
    if ((SECONDS >= deadline)); then
      echo "FAIL $url did not answer within ${timeout}s" >&2
      exit 1
    fi
    sleep 3
  done
done

# The static page, and the single-page fallback: any other path answers with it
get "$core/"
cp "$body_file" "$home_file"
expect "GET / is HTML" is_html
expect "GET / is the static page" grep -q '<title>Finance Dashboard API</title>' "$home_file"
get "$core/accounts/42/budget"
expect "GET /accounts/42/budget falls back to the static page" cmp -s "$body_file" "$home_file"

# Swagger
get "$core/docs"
expect "GET /docs is HTML" is_html
get "$core/docs-json"
expect "GET /docs-json is OpenAPI JSON" grep -q '"openapi"' "$body_file"

# Science
get "$science/health"
expect "GET science /health is healthy" grep -q '"status":"healthy"' "$body_file"

echo "Compose smoke test passed"
