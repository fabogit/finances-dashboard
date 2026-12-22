---
description: Run the verification commands (types, lint, format, unit, end-to-end, client, Python) and report their real output.
---

# Verify a change

Run this before reporting results or asking for the go-ahead on a pull request. Details and troubleshooting: [`documents/development/testing.md`](../../documents/development/testing.md).

1. **Prerequisites.** `backend-core/.env.test` exists (from `.env.test_example`); Docker is running; port 5433 is free. For the Compose smoke, `.env.compose` exists too and ports 5432, 3000 and 8000 are free. For Python, the environment from [setup.md](../../documents/development/setup.md#python-environment) is installed.
2. **Run every command** in [Verification commands](../../documents/development/testing.md#verification-commands), in the table's order. The Python rows apply when `backend-science/` or its contract changed, the client rows when `client-preview/` changed, the Docker and Compose rows when one of the files listed [below the table](../../documents/development/testing.md#verification-commands) changed.
3. **Report** the real output: the summary lines (Vitest `Test Files … passed`, `Tests … passed`; pytest `… passed in …s`) and every failure in full. Never summarise a run as "all green" without the output.
4. **On failure**, see [Troubleshooting](../../documents/development/testing.md#troubleshooting); a test that fails before your change is reported as such, not fixed silently.
