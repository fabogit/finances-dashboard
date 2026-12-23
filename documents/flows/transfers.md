# Transfers

Money moved between two of the user's own accounts: a linked pair of transactions with opposite amounts. When one side is created, the other is generated; when the other account is imported later, the generated side is recognised instead of duplicated. Models and fields are defined in the [data model](../domain/data-model.md).

**Decisions:** D-24 (linked pair, generated counterpart, manual transfers through `POST /transfers`), D-25 (kind `TRANSFER`; only transfers that cross the on/off-budget boundary count as income or spending, [ADR-0008](../adr/0008-transaction-kind.md)), D-28 (transfers between on-budget accounts are uncategorised), D-16 (approximate matching recognises the generated side, [ADR-0007](../adr/0007-layered-deduplication.md)), D-11 (balances derived, so both balances are right at once), D-70 (each side points to the other), D-71 (the category on the on-budget side only), D-72 (no payee on transfers), D-73 (what stays in sync, and linking existing transactions), D-114 (no counterpart before the other account's starting balance), D-115 (a side on a closed account), D-139 and D-144 (the account lock of both accounts), D-145 (what becomes a side, zero, no unlinking, no change of account), D-146 (the notes of two linked transactions), D-147 (the closing transfer, and a side on a closed account).

## Behaviour

### The pair

A transfer is two transactions with `Transaction.kind` = `TRANSFER`, one on each account, with opposite `Transaction.amount`, each pointing to the other through `Transaction.transferId`, as in Actual Budget (D-70). Both are written in one database transaction. The two accounts belong to the same user and are different.

### Creating a transfer

- **By hand:** `POST /transfers` with the source account, the destination account, the amount and the date (D-24). Both sides are created with that date: the source with the negative amount, the destination with the positive one.
- **From an existing transaction:** the user, a rule or the import preview marks a transaction as a transfer to another account (D-23, D-24). It becomes the first side and keeps its date, amount and notes; the counterpart is generated on the other account with the same date, the opposite amount and the same notes. Only a `REGULAR` transaction with an amount other than 0 becomes a side: an adjustment is converted first (D-69), and a starting balance or a side of another transfer never does (D-145).
- **By linking two existing transactions:** two `REGULAR` transactions on different accounts of the user, with exactly opposite amounts other than 0, can be linked into a transfer (D-73, D-145). Both become `TRANSFER`, point to each other and keep their dates; the category follows the [Category](#category) rules. The two sides share their notes: those of the one that has them go on the other, and two transactions with different notes are not linked until the user makes them the same or clears one, so that no note is dropped silently (D-146). Merging an imported row with a generated side is this same operation.
- **Before the other account's starting balance:** a transfer whose counterpart would be dated before the starting balance of the account it is generated on is rejected, whichever way it is created (by hand, from an existing transaction, by a rule, or the closing transfer of an account), with an error that names that account and its opening date. The starting balance already contains every movement before its date ([balances flow](balances.md#opening-an-account), D-65); to record the transfer, the user first moves it back (D-114, TRF-11). In the import preview such a row is flagged as before the starting balance. Linking two existing transactions is not affected: both already exist after their starting balances.
- **When an account is closed:** its balance is moved by a transfer dated today, with the notes "Closing account", written like a transfer by hand: the same pair, the same category rule and the same check of the other account's starting balance (`writeTransferPair`, D-70, [balances flow](balances.md#closing-and-deleting-an-account)). Closing an on-budget account into an off-budget one also needs the category of its on-budget side, as in Actual Budget (D-147).
- **Under the lock of both accounts:** every way of creating a transfer, and every edit or deletion of a side, takes the account lock of both accounts at once, in one query and in order of id, and reads again under it what it decides on, such as the starting balance of the other account ([balances § Concurrent writes](balances.md#concurrent-writes), D-139, D-144).
- **In the import preview** a transfer is only ever a suggestion, confirmed by the user (D-24): from a rule, or from the heuristic "opposite amount on another of the user's accounts, date within a few days". The details are in the [import flow](import.md#transfer-suggestions).

### When the other side is imported later

The generated counterpart already moves the destination account's balance. When the user later imports the destination account's statement, the row for the same movement is matched against the generated side by the approximate duplicate check (same account, same amount, date within the window), and the preview proposes to merge them; after the merge one transaction remains, still linked to the first side (D-16, D-24). Which fields the bank row brings into the merged transaction is defined in the [import flow](import.md#merging-a-row-with-an-existing-transaction).

### Category

| Source account | Destination account | Category | Counts as |
| --- | --- | --- | --- |
| on-budget | on-budget | none on either side (D-28) | nothing: only the balances move |
| off-budget | off-budget | none on either side | nothing: only the balances move |
| on-budget | off-budget | on the on-budget side | spending (D-25) |
| off-budget | on-budget | on the on-budget side | income (D-25) |

In a transfer that crosses the boundary only the on-budget side carries the category, as in Actual Budget; the off-budget side has none, so the movement counts once (D-71).

### Payee

A transfer has no payee: `Transaction.payeeId` is `null` on both sides, and the other account is reached through `Transaction.transferId` (D-72). Rules mark a transaction as a transfer with their own "transfer to account" action (D-23). When a transaction with a payee becomes a transfer, its payee is cleared.

### Editing a transfer

As in Actual Budget (D-73):

- **In sync:** the amount and the notes. Changing one side's amount changes the other's to the opposite; changing one side's notes changes the other's.
- **Independent:** the date, because banks book the two sides on different days, and the category, which only the on-budget side can carry.

A side is edited and deleted through the transaction routes ([API](#api)). Its amount cannot become 0, its account never changes, and it does not turn back into a `REGULAR` transaction: there is no unlinking, so a transfer recorded by mistake is deleted, which deletes both sides, and the transactions are recorded again (D-145).

### Deleting a transfer

Deleting either side deletes both, in one database transaction (D-24, as in Actual Budget).

## Invariants

- The two sides are on different accounts of the same user, have opposite amounts and kind `TRANSFER`, and point to each other (TRF-1, TRF-3, TRF-8).
- Neither side exists without the other (TRF-5).
- The two sides always have opposite amounts and the same notes; their dates may differ (TRF-9).
- A transfer has no payee on either side (TRF-1).
- A transfer that does not cross the on/off-budget boundary has no category on either side and never counts as income or spending (TRF-1, TRF-7).
- A transfer that crosses the boundary counts once: as spending when money leaves the budget, as income when it enters (TRF-2, TRF-6).

## Edge cases

- **The two sides booked on different days** (−500 on 5 October, +500 on 6 October): the pair stays linked; each balance moves on its own date (TRF-4).
- **The other side never imported** (cash, an off-budget account updated by hand): the generated side stays as it is and keeps the destination balance right (TRF-3).
- **The generated side not recognised at import** (the bank date falls outside the window): the row appears in the preview as a new transaction, not as a duplicate; the user can still merge it by hand or discard it. Nothing is merged or dropped silently (D-16).
- **Source and destination are the same account:** rejected (TRF-8), whichever way the transfer is created.
- **An amount of 0:** a transfer moves something. A transfer by hand of 0 is refused by the schema, a side edited to 0 answers `422 TRANSFER_AMOUNT_ZERO`, a transaction of 0 does not become a side, and two transactions of 0 are not linked (D-145).
- **What becomes a side:** only a `REGULAR` transaction (D-145). An adjustment is converted into a `REGULAR` transaction first (D-69); a starting balance never becomes one, and a side of a transfer is not linked to a third transaction.
- **Unlinking a transfer, or moving a side to another account:** not available; the transfer is deleted and recorded again (D-145).
- **A side on a closed account:** follows the rules for closed accounts in the [balances flow](balances.md#closing-and-deleting-an-account): no new transfer to or from it, in any way (by hand, from a transaction, by linking); the amount and the deletion of an existing pair are rejected from either side with `409 ACCOUNT_CLOSED`, while the notes and the category of the on-budget side can change, and so can the date of the side on the open account, which moves only that side (D-115, D-147, BAL-16).
- **An account deleted by force:** the other side of each of its transfers becomes a `REGULAR` transaction with no `transferId`, keeping its amount, date and category; on a closed account too (D-80, D-147, BAL-12).
- **A counterpart before the other account's starting balance:** rejected (D-114, TRF-11).

## Divergences from Actual Budget

1. **Transaction kind.** Actual Budget recognises a transfer by its transfer payee; here a transfer has its own kind, `TRANSFER`, which the analytics rule reads directly (D-25, [ADR-0008](../adr/0008-transaction-kind.md)).
2. **No transfer payees.** In Actual Budget the payee of a transfer *is* the other account, through one transfer payee per account. Here a transfer has no payee: the link is the other transaction, and rules use a "transfer to account" action (D-23, D-72).

## API

The routes of the core, under `/api/v1`; Swagger (`/docs`) has every schema. Amounts are in cents, dates are `YYYY-MM-DD`. Errors use the format of the exception filter, with the code in `error`; a request that is not valid is a `400` whose message starts with the path of the field, or has no path when the id in the URL, the body as a whole or its JSON is wrong. A creation answers both sides, `{ from, to }`, `from` being the side with the negative amount.

| Route | What | Errors |
| --- | --- | --- |
| `POST /transfers` | `{ fromAccountId, toAccountId, amount, date, categoryId?, notes? }`: records a transfer by hand; `amount` is positive, the source gets it negative (TRF-1) | `409 ACCOUNT_CLOSED`, `422 UNKNOWN_ACCOUNT`, `422 UNKNOWN_CATEGORY`, `422 TRANSFER_SAME_ACCOUNT`, `422 DATE_BEFORE_STARTING_BALANCE`, `422 COUNTERPART_BEFORE_STARTING_BALANCE`, `422 CATEGORY_NOT_ALLOWED`, `503 ACCOUNT_BUSY` |
| `POST /transfers/from-transaction` | `{ transactionId, accountId, categoryId? }`: the transaction becomes the first side, the counterpart is generated on `accountId` | `409 ACCOUNT_CLOSED`, `422 UNKNOWN_TRANSACTION`, `422 UNKNOWN_ACCOUNT`, `422 UNKNOWN_CATEGORY`, `422 NOT_TRANSFERABLE`, `422 TRANSFER_SAME_ACCOUNT`, `422 TRANSFER_AMOUNT_ZERO`, `422 TRANSFER_AMOUNT_OUT_OF_RANGE`, `422 COUNTERPART_BEFORE_STARTING_BALANCE`, `422 CATEGORY_NOT_ALLOWED`, `503 ACCOUNT_BUSY` |
| `POST /transfers/links` | `{ transactionIds: [a, b] }`, two different ids (one twice is a `400`): links two transactions into a transfer; answers `200` (TRF-10) | `409 ACCOUNT_CLOSED`, `422 UNKNOWN_TRANSACTION`, `422 NOT_TRANSFERABLE`, `422 TRANSFER_SAME_ACCOUNT`, `422 AMOUNTS_NOT_OPPOSITE`, `422 NOTES_DIFFER`, `503 ACCOUNT_BUSY` |
| `PATCH /transactions/:id`, `DELETE /transactions/:id` | Edit or delete a side ([balances § API](balances.md#api)): the amount and the notes change on both sides, the deletion deletes both (TRF-5, TRF-9) | on a side also `422 PAYEE_NOT_ALLOWED`, `422 TRANSFER_AMOUNT_ZERO`, `422 TRANSFER_AMOUNT_OUT_OF_RANGE`, and `409 KIND_NOT_CONVERTIBLE` for `kind: 'REGULAR'` |

The table leaves out `409 DB_FOREIGN_KEY`, the answer when a row named in the body is deleted by another request between the check and the write (D-143); Swagger lists it on the routes concerned.

`categoryId` in a creation is allowed only when the transfer crosses the on/off-budget boundary, and goes on its on-budget side; without it, a transaction that becomes a side keeps its category only if it is that side, and linking keeps a category only there ([Category](#category)). `TRANSFER_AMOUNT_OUT_OF_RANGE` answers the one amount whose opposite does not fit in an amount, −21,474,836.48 (D-59). An account, a category or a transaction of another user in a body answers the `422` of an id that does not exist, naming the field (D-143); a side of another user answers `404 TRANSACTION_NOT_FOUND`, as one that does not exist (D-48). A `503 ACCOUNT_BUSY` carries `Retry-After`; nothing was written, and the same request can be sent again. The statuses follow the convention of [architecture § Backend core modules](../architecture/overview.md#backend-core-modules) (D-140).

## Examples

### TRF-1 · A transfer between two on-budget accounts

- **Given** accounts "Checking" and "Deposit", both on-budget
- **When** a transfer of 500.00 from "Checking" to "Deposit" dated 2026-10-10 is created with `POST /transfers`
- **Then** "Checking" has a `TRANSFER` of −500.00 and "Deposit" a `TRANSFER` of +500.00, both dated 2026-10-10
- **And** each points to the other
- **And** neither has a category nor a payee
- **And** October's spending and income do not include them

### TRF-2 · A transfer to an off-budget account is spending

- **Given** account "Checking", on-budget, and account "Brokerage", off-budget
- **When** a transfer of 300.00 from "Checking" to "Brokerage" dated 2026-10-15 is created, with category "Savings › Investments"
- **Then** the −300.00 on "Checking" has category "Savings › Investments"
- **And** the +300.00 on "Brokerage" has no category
- **And** October's spending includes 300.00 in "Savings › Investments"

### TRF-3 · Marking an imported row as a transfer generates the counterpart

- **Given** accounts "Checking" and "Deposit", both on-budget
- **When** on 2026-10-05 the "Checking" statement is imported and the row "BONIFICO A FAVORE DI CONTO DEPOSITO" of −500.00 dated 2026-10-05 is marked as a transfer to "Deposit" in the preview, and the import is confirmed
- **Then** the row is saved on "Checking" as a `TRANSFER` of −500.00
- **And** a `TRANSFER` of +500.00 dated 2026-10-05 is generated on "Deposit", linked to it
- **And** the balance of "Deposit" includes the +500.00 from 2026-10-05

### TRF-4 · Importing the other side later merges it with the generated one

- **Given** the transfer of TRF-3
- **When** on 2026-10-20 the "Deposit" statement is imported and contains +500.00 dated 2026-10-06
- **Then** the preview shows that row as a possible duplicate of the generated +500.00
- **When** the user confirms the merge
- **Then** "Deposit" has one `TRANSFER` of +500.00 for this movement, still linked to the −500.00 on "Checking"

### TRF-5 · Deleting one side deletes both

- **Given** the transfer of TRF-1
- **When** the +500.00 on "Deposit" is deleted
- **Then** the −500.00 on "Checking" is deleted too
- **And** the balances of both accounts are as before the transfer

### TRF-6 · A transfer from an off-budget account is income

- **Given** account "Brokerage", off-budget, and account "Checking", on-budget
- **When** a transfer of 1,000.00 from "Brokerage" to "Checking" dated 2026-10-20 is created, with category "Income › Investment income"
- **Then** the +1,000.00 on "Checking" has that category and the −1,000.00 on "Brokerage" has none
- **And** October's income includes 1,000.00

### TRF-7 · A transfer between two off-budget accounts

- **Given** accounts "Brokerage" and "Pension fund", both off-budget
- **When** a transfer of 2,000.00 from "Brokerage" to "Pension fund" is created
- **Then** neither side has a category
- **And** neither spending nor income includes it
- **And** the Net Worth does not change

### TRF-8 · A transfer to the same account is rejected

- **Given** account "Checking"
- **When** a transfer from "Checking" to "Checking" is requested
- **Then** it is rejected and nothing is written

### TRF-9 · Editing the amount of one side

- **Given** the transfer of TRF-1
- **When** the −500.00 on "Checking" is changed to −450.00
- **Then** the side on "Deposit" becomes +450.00
- **When** the notes of the side on "Checking" are set to "Emergency fund"
- **Then** the side on "Deposit" has the notes "Emergency fund" too
- **When** the date of the side on "Deposit" is changed to 2026-10-11
- **Then** the side on "Checking" stays dated 2026-10-10

### TRF-10 · Linking two existing transactions

- **Given** a `REGULAR` −200.00 on "Checking" dated 2026-10-03 and a `REGULAR` +200.00 on "Deposit" dated 2026-10-04, both on-budget
- **When** the user links them as a transfer
- **Then** both become `TRANSFER`, point to each other, lose their category and keep their dates
- **When** the user tries to link −200.00 on "Checking" with +150.00 on "Deposit"
- **Then** it is rejected, because the amounts are not opposite

### TRF-11 · A counterpart before the other account's starting balance

- **Given** account "Checking", opened on 2026-01-01, and account "Deposit", opened on 2026-06-01 with a starting balance of 1,000.00
- **When** the user records a transfer of 300.00 from "Checking" to "Deposit" dated 2026-03-01
- **Then** it is rejected, because "Deposit" opens on 2026-06-01
- **And** nothing is written on either account
- **When** the user moves the starting balance of "Deposit" to 2026-02-01 and records the transfer again
- **Then** both sides are created, dated 2026-03-01
