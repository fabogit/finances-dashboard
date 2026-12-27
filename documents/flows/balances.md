# Balances

How an account opens, how its balance and its history are computed, how it is reconciled with the bank, how the value of an investment changes, and how an account is closed. The balance is never stored: it is always the sum of the account's transactions. Models and fields are defined in the [data model](../domain/data-model.md).

**Decisions:** D-07 (investments as off-budget accounts with value adjustments; EUR only), D-11 (balances derived from transactions, starting balance as a transaction, [ADR-0003](../adr/0003-derived-balances.md)), D-12 (starting balance and reconcile in the MVP), D-25 (transaction kinds, [ADR-0008](../adr/0008-transaction-kind.md)), D-30 (calendar dates; the user's time zone decides "today"), D-48 (every query scoped to the user), D-59 (amounts in cents), D-61 (account types), D-63, D-80 and D-81 (closing, deleting and reopening an account), D-64 (on-budget fixed at creation), D-65 (starting balance rules), D-66 (current balance stops at today), D-67 (reconciliation and revaluation as one operation), D-68 (no cleared state in the MVP), D-69 (no category on starting balances and adjustments; an adjustment can become a regular transaction), D-91 (rules that reference a deleted account), D-96 (off-budget transactions have no category and stay out of income and spending), D-106 (an account with a savings goal cannot be deleted), D-114 (no transfer counterpart before the starting balance), D-115 (only the classification changes on a closed account), D-139 (the account lock), D-140 (error statuses), D-141 (a deadlock answered `503`), D-143 (a reference in the body answers `422`), D-144 (every write of a transaction takes the account lock), D-147 (the details of closing, reopening and deleting an account).

## Behaviour

### Opening an account

The user creates an account with a name, a type, on-budget or off-budget (`Account.isOnBudget`), a starting balance and the date it applies to. The account and its `STARTING_BALANCE` transaction are written together, in one database transaction. The starting balance has no category and no payee: it is neither income nor spending (D-25, D-69).

Whether the account is on-budget is chosen here and never changes: it decides how past transfers and analytics count. To change it, the user closes the account and opens a new one (D-64).

Rules of the starting balance (D-65):

- every account has exactly one, created with the account, also when it is 0: its date is the date the account opens, which may be after today (the account then has a balance of 0 until that date);
- its amount and its date can be edited; it is never deleted on its own, only with its account;
- a transaction dated before it is rejected, because the starting balance already contains every movement before its date. In an import, such a row is flagged in the preview. To record earlier movements, the user first moves the starting balance back.
- the same holds for the side of a transfer generated on this account: a transfer whose counterpart would be dated before this account's starting balance is rejected (D-114, [transfers flow](transfers.md#creating-a-transfer), TRF-11).

### Balance at a date

The balance of an account at a date `d` is the sum of `Transaction.amount` over the account's transactions with `Transaction.date` ≤ `d`, of every kind. The history is the same sum taken at each date (a cumulative sum by date, computed by the database); any granularity, daily or month-end, is a reading of the same sum.

The current balance is the balance at today's date in the user's time zone (D-30). Transactions dated in the future do not count in it: they are shown apart, as upcoming, and count from their own date (D-66). The current balance therefore matches what the bank shows today.

Before the date of its starting balance an account has no transactions, so its balance there is 0, at a date and in the history.

Because nothing is stored, a back-dated import, an edit or a deletion changes the balance from its date onwards, and only from there. There are no deltas to apply, so two concurrent edits cannot apply one twice.

### Setting the balance at a date

Reconciling an account with the bank and changing the value of an investment are one operation: the user sets the balance of an account at a date (D-67).

1. **Preview.** The user enters the balance and the date, which defaults to today. The system compares it with the derived balance at that date and shows the difference. Nothing is written yet.
2. **Confirm.** The difference is computed again, under the [account lock](#concurrent-writes), from the balance the user entered: a transaction changed since the preview is taken into account, and the balance at that date ends up as the user entered it. If they differ, the difference is recorded as an `ADJUSTMENT` on the account, dated on the date the user gave. If they match, nothing is written, so a confirmation sent twice writes one adjustment.

The date may be after today: the adjustment then counts from that date, like any future-dated transaction (D-66). It may not be before the starting balance (D-65): the preview refuses it too, since it could not be confirmed. Neither can a difference past the largest amount of a transaction (D-59).

The two uses:

- **Reconciling with the bank.** The user enters the balance on the bank statement at the statement's date. A reconciliation done late, such as at 10 November for the end of October, still dates the adjustment at the end of October, so October's balance is right.
- **Changing the value of an investment.** An off-budget account that holds an investment, a property or a vehicle has no transaction for every price change; the user enters its current value (D-07, D-11).

Adjustments move the balance and the Net Worth, never income or spending, and have no category (D-25, D-69). If the user finds out what an adjustment was, such as forgotten bank fees, they can convert it into a `REGULAR` transaction with a category; from then on it counts as spending (D-69). On an off-budget account the converted transaction has no category and stays out of income and spending, like every transaction of an off-budget account (D-96, [analytics](analytics.md#what-counts)).

Transactions have no cleared or reconciled state in the MVP: reconciliation compares the derived balance at a date, and nothing is locked (D-68). A movement the user recorded by hand that the bank has not booked yet by the reconciliation date makes the difference wrong. The preview shows the difference before anything is written, so the user can fix that transaction's date first.

### Concurrent writes

A write that reads the balance of an account, or the dates of its transactions, before writing one first takes the **account lock**: it locks the account's row in its database transaction, so two such writes on one account run one after the other, and the second reads what the first wrote. Without it, two confirmations of the same balance would both read the same derived balance and both write the difference, and a starting balance moved later could pass a transaction written at the same time before its new date. Confirming a balance and editing the starting balance take it, and so does every write of the transactions module: creating, editing, converting and deleting a transaction, and every way of creating a transfer, on the accounts of the rows it touches, reading again under the lock what it decides on; so do closing, reopening and both deletions of an account (#134); the import (#93) will (D-139, D-144, D-147). Only reads never wait for it: a descriptive change (a name, a type) does not take it but waits while it is held, since it writes the same row, and so does any write of a transaction on the account, whose foreign key reads the row.

A write that changes several accounts, such as a transfer, takes the lock of every one of them at once, in one query and in order of id, so two writes that name the same accounts in different orders queue one behind the other instead of deadlocking. The wait is bounded: a write that cannot take the lock within three seconds, held by a write that is stuck or unusually slow, writes nothing and answers `503 ACCOUNT_BUSY` with a `Retry-After` header, and the same request can be sent again (D-139, D-140). The order of id rules out a deadlock only between writes that take the account lock; should another write take the same rows in the other order, the database breaks the cycle by aborting one of them, and if that is the write holding the account lock, it writes nothing and answers the same `503 ACCOUNT_BUSY` (D-141). Linking two transactions of one category while that category is being deleted is such a cycle: the link updates its two rows in order of id, the deletion moves them in the order it scans them.

Closing an account locks it and the account its balance moves to, and reads under the lock whether it is closed, its transactions after today and its balance: a transaction written while the closure waits is moved with the balance, one written after it is refused. A forced deletion locks the account and the accounts of the other sides of its transfers, which it reads first and again under the lock: a transfer written into the account meanwhile adds an account it did not lock, and an account it locked may be gone, deleted by force meanwhile; either way the deletion starts again once, locking what it now reads, and if that happens a second time it answers `503 ACCOUNT_BUSY`; a transfer deleted meanwhile only leaves a lock unused. A transfer written after the deletion finds no account. Converting the other sides updates rows that may have a category, so the deletion can meet a category deletion in the cycle described above, with the same answer (D-147).

A write that holds the account lock can also wait for a row that is not an account: a transaction written on a category whose deletion holds it ([categories § Concurrent writes](categories.md#concurrent-writes), D-141). That wait has the same bound and the same answer, `503 ACCOUNT_BUSY`: the request cannot tell which lock it waited for, and what the client must do is the same, since nothing was written and the same request can be sent again. A deletion that finishes first leaves the category gone, and the write answers the `409 DB_FOREIGN_KEY` of the exception filter (D-143).

Reading takes no lock. An account and its balance are read in one snapshot of the database, so an account deleted meanwhile is answered with its balance or not at all, never with a balance of 0.

### Debt accounts

A mortgage or a loan is an off-budget account of type `LOAN` with a negative balance: its starting balance is the debt, with a minus sign, and each repayment is a transfer into it. Its balance moves towards zero and lowers the Net Worth while negative.

### Closing and deleting an account

As in Actual Budget (D-63, D-80, D-81), with the details of D-147:

- **An account whose only transaction is a starting balance of 0** is deleted, with it. A starting balance other than 0 moved the Net Worth from its date, as in Actual Budget, where it is a transaction like any other: that account is closed, or deleted by force, which shows that the past Net Worth changes.
- **An account with transactions is closed.** If its balance is not zero, the user chooses another account and the remaining balance is moved there with a transfer dated today, with the notes "Closing account". If that transfer crosses the on/off-budget boundary, its on-budget side takes a category, and it counts as spending or income like any such transfer ([transfers flow](transfers.md#category)): closing an on-budget account into an off-budget one needs that category, as in Actual Budget, whose closing dialog asks for it (`422 CATEGORY_REQUIRED`); closing an off-budget account into an on-budget one accepts one and does not need it (D-147). `Account.closedAt` is set, no new transactions are accepted on the account, and its history stays in the balances and in the Net Worth. The closing transfer follows D-114: if the chosen account opens after today, it is rejected. A negative balance, such as a card's debt, is moved the same way, in the other direction: the chosen account pays it, and the positive side is on the account being closed.
  - The balance moved is the balance today, and an account with a transaction dated after today, its starting balance included, is not closed until that transaction is moved to today or earlier, or deleted (`409 ACCOUNT_HAS_FUTURE_TRANSACTIONS`): the balance today is then its balance at every later date, and stays 0 once it is closed.
  - With a balance of 0 nothing is moved, and no account is needed; an account or a category named all the same is checked (D-143) and not used.
  - An account with no transaction but its starting balance, of 0 or not, can be closed too.
  - The balance is not moved into a closed account (`409 ACCOUNT_CLOSED`, naming it), nor into the account being closed (`422 TRANSFER_SAME_ACCOUNT`); a balance to move needs an account (`422 TRANSFER_ACCOUNT_REQUIRED`).
- **A closed account can be reopened:** `Account.closedAt` goes back to `null`, its history is untouched, and it accepts transactions again. Reopening an account that is open answers it as it is, and writes nothing; closing an account that is closed is refused (`409 ACCOUNT_CLOSED`), because a second closure may name another account, so it is not the same request sent again.
- **A forced deletion** is a separate action, shown with a warning that the account and all its transactions are deleted and that the past Net Worth changes; its preview answers what it would delete and convert, and writes nothing. It removes the account and all its transactions, in one database transaction. The counterparts of its transfers, on other accounts, become `REGULAR` transactions with no `transferId`, so the other balances do not change. Each keeps its category, as in Actual Budget: the on-budget side of a transfer that crossed the boundary keeps the one it had, and the side of a transfer between two on-budget accounts had none, so it joins the uncategorised transactions (CAT-3). A counterpart on a closed account is converted too, since its amount and date do not change, and a closed account can be deleted by force.

**On a closed account only the classification changes** (D-115). Its transactions accept a new category, payee or notes, so its history can still be recategorised, also by rules applied to existing transactions. Everything that would move its balance is rejected with an invitation to reopen the account (`409 ACCOUNT_CLOSED`): a new transaction, a change of amount or date, a deletion, linking a transfer, and editing the starting balance (moving a transaction to another account and unlinking a transfer are not available on any account, D-145). The transaction routes enforce it from the state of the locked account. An amount or a date sent with the value the transaction already has changes nothing and is accepted; converting an adjustment into a `REGULAR` transaction, with a category and a payee, is a classification and is accepted too (D-147). This holds from the other side of a transfer too, because the amount and the deletion are shared by both sides ([transfers flow](transfers.md#editing-a-transfer)). The balance of a closed account therefore stays the one it had when it was closed (BAL-16).

When an account is deleted, with or without a forced deletion, the rules that reference it change as for a deleted payee: a "transfer to" action is removed, and a condition on the account is kept and shown as "deleted account" (D-91, [rules and payees flow](rules-payees.md#what-rules-reference)). A closed account keeps its rules.

An account that a savings goal uses, archived or not, cannot be deleted, with or without force, until the goal is moved to another account or deleted (D-106, [goals flow](goals.md#when-the-account-closes)). Closing it is allowed.

### On-budget and off-budget

`Account.isOnBudget` decides whether the account's transactions count as income and spending and whether a transfer to or from it crosses the budget boundary (D-25); the rules are in the [transfers flow](transfers.md). Net Worth counts every account, on-budget and off-budget.

## Invariants

- The balance at a date is the sum of the transactions dated up to that date, whatever day they were written (BAL-1, BAL-7).
- Starting balances and adjustments move the balance and the Net Worth, never income or spending, and have no category (BAL-2, BAL-5, BAL-11).
- Every account has exactly one starting balance, and no transaction is dated before it (BAL-5, BAL-6).
- The current balance includes no transaction dated after today (BAL-10).
- Setting the balance at a date that matches the derived balance writes nothing (BAL-4), and two confirmations of the same balance write one adjustment (BAL-7).
- Closing an account never changes its past balances or the past Net Worth (BAL-9).
- A closed account accepts no new transaction and no change that moves its balance until it is reopened; its category, payee and notes can change (BAL-9, BAL-14, BAL-16).
- Only the user's own accounts and transactions are read or written (D-48).

## Edge cases

- **A back-dated transaction** changes the balance from its date onwards and leaves earlier dates untouched (BAL-1).
- **A transaction before the starting balance** is rejected; in an import the row is flagged in the preview (BAL-6).
- **A starting balance of zero** still opens the account on its date.
- **Concurrent edits** of different transactions of the same account give the sum of both; there is no stored balance to race on (BAL-7).
- **A reconciliation in the past** (a statement balance at the end of last month) compares the balance at that date, not today's, and dates the adjustment there (BAL-3).
- **A movement recorded by hand and not yet booked by the bank** at the reconciliation date makes the difference wrong; the preview shows it before anything is written, and the user moves that transaction to the date the bank books it (D-68).
- **A transfer to a closed account** is rejected like any new transaction on it (BAL-9).
- **A transfer, or the closing transfer, into an account that opens later** is rejected, because its counterpart would be dated before that account's starting balance (D-114, TRF-11).
- **Editing the other side of a transfer to a closed account:** its notes can change, on both sides as always; its amount and its deletion are rejected (D-115, BAL-16).
- **Several transactions on the same date** count in full on that date, whatever their `time`.
- **A balance before the starting balance** is 0, at a date and as the first point of a history that starts earlier.
- **A starting balance dated after today** opens the account all the same; its current balance is 0 until that date.
- **Moving the starting balance** to the date of an existing transaction is accepted: only a transaction *before* it is forbidden (D-65).
- **Setting the balance at a date before the starting balance** is refused, in the preview as in the confirmation (D-65). Setting it at a future date is accepted.
- **On a closed account** the balances can be read and a balance previewed, and the name, the type, the institution and the default import template can change, since none of them moves the balance; editing the starting balance and confirming a balance are refused (D-115).
- **Two confirmations of the same balance at the same time** write one adjustment: the second waits for the account lock and finds no difference (BAL-7).
- **An account busy with another write** for longer than the lock timeout: the write that waits for it gives up, writes nothing and answers `503 ACCOUNT_BUSY` with `Retry-After`; sending the same request again is safe (D-139).
- **Two writes on the same accounts in different orders**, such as two transfers between the same two accounts in opposite directions, run one after the other and never deadlock (D-139).
- **Closing an account with a transaction dated after today** is refused until that transaction is moved or deleted (D-147).
- **Closing an on-budget account into an off-budget account without a category** is refused (`422 CATEGORY_REQUIRED`), as in Actual Budget; the other way round the category is optional (BAL-15, D-147).
- **Closing an account with a balance of 0** writes no transfer; closing one with a negative balance moves it from the chosen account (BAL-9).
- **A balance to move that does not fit in the amount of a transaction** (D-59) is refused with `409 CLOSING_BALANCE_OUT_OF_RANGE`; nothing is written.
- **Two closures of two accounts into each other at the same time** run one after the other: the second finds its destination closed (D-139).
- **Deleting an account whose only transaction is a starting balance other than 0** is refused: the account is closed, or deleted by force (D-147).
- **A transfer between two on-budget accounts, its account deleted by force:** the side left is a `REGULAR` transaction with no category, among the uncategorised (D-80, CAT-3).
- **Names:** an account's name and its institution are at most 100 characters, after trimming.

## Divergences from Actual Budget

1. **Starting balances and adjustments are not income.** In Actual Budget the starting balance of an on-budget account goes to the income category "Starting Balances", and a reconciliation adjustment is an ordinary transaction that can be categorised and counts in the budget. Here both have their own kind and never count as income or spending (D-25, [ADR-0008](../adr/0008-transaction-kind.md)).
2. **Revaluation through adjustments of their own kind.** Actual Budget creates a reconciliation transaction to bring an off-budget asset to its new value; here it is an `ADJUSTMENT`, so analytics can tell it apart from real movements (D-07, D-25).
3. **No cleared state and no locking.** Actual Budget reconciles against the transactions marked as cleared and then locks them; here reconciliation compares the derived balance at a date, and nothing is locked (D-68).
4. **The adjustment is dated on the date the user gives.** Actual Budget always dates the reconciliation adjustment today; here it takes the date of the balance being set, so a late reconciliation still corrects the right month (D-67).
5. **The current balance stops at today.** Actual Budget includes future-dated transactions in the account balance; here they are shown apart, so the balance matches the bank's (D-66).
6. **No transaction before the starting balance.** Actual Budget accepts them; here they are rejected, because the starting balance already contains them (D-65), and so is a transfer whose counterpart would fall there (D-114).
7. **A closed account is protected.** Actual Budget only hides the import and bank sync of a closed account and leaves it out of the account pickers; its transactions can still be added, edited and deleted. Here it accepts no new transaction and no change that moves its balance, only a new category, payee or notes (D-63, D-115).
8. **Closing an account with no transactions closes it.** Actual Budget deletes an account it is asked to close when it has no transactions; here closing it closes it, and deleting it is a separate request (D-147).
9. **No closure with future transactions.** Actual Budget moves the whole balance, future transactions included, so a closed account shows the opposite of its future transactions until their date. Here the closure is refused until they are moved or deleted, so that the balance moved is the current balance (D-66) and a closed account stays at 0 (D-147).
10. **Closing a closed account is refused.** Actual Budget does nothing; here it answers `409 ACCOUNT_CLOSED`, because a second closure may name another account (D-147).

## API

The routes of the core, under `/api/v1`; Swagger (`/docs`) has every schema. Amounts and balances are in cents, dates are `YYYY-MM-DD`. Errors use the format of the exception filter, with the code in `error`; a request that is not valid is a `400` whose message starts with the path of the field, or has no path when the id in the URL, the body as a whole or its JSON is wrong.

| Route | What | Errors |
| --- | --- | --- |
| `POST /accounts` | Opens an account with its starting balance; answers the account | `409 ACCOUNT_NAME_TAKEN` |
| `GET /accounts` | Every account of the user, closed ones included, by name, each with its current balance | — |
| `GET /accounts/:id` | One account with its current balance | `404 ACCOUNT_NOT_FOUND` |
| `PATCH /accounts/:id` | Name, type, institution and `defaultImportTemplateId`, the template used when an upload names none ([import flow](import.md#uploading-a-file)); `null` clears either of the last two; `isOnBudget` is refused with a `400` (D-64) | `404`, `409 ACCOUNT_NAME_TAKEN`, `422 UNKNOWN_DEFAULT_IMPORT_TEMPLATE`, `503 ACCOUNT_BUSY` |
| `PATCH /accounts/:id/starting-balance` | Amount and date of the starting balance | `404`, `409 ACCOUNT_CLOSED`, `422 STARTING_BALANCE_AFTER_TRANSACTION`, `503 ACCOUNT_BUSY` |
| `GET /accounts/:id/balance?date=` | The balance at a date, today by default | `404` |
| `GET /accounts/:id/balance-history?from=&to=` | The balance at `from`, then at each later date with transactions up to `to`; by default from the starting balance (or from `to`, if the starting balance is after it) to today | `400` when `to`, today by default, is before `from`; `404` |
| `POST /accounts/:id/balance-adjustments/preview` | `{ balance, date? }`: the difference from the derived balance; writes nothing | `404`, `422 DATE_BEFORE_STARTING_BALANCE`, `422 ADJUSTMENT_OUT_OF_RANGE` |
| `POST /accounts/:id/balance-adjustments` | `{ balance, date? }`: writes the difference as an `ADJUSTMENT`; `adjustment` is `null` when there is none | `404`, `409 ACCOUNT_CLOSED`, `422 DATE_BEFORE_STARTING_BALANCE`, `422 ADJUSTMENT_OUT_OF_RANGE`, `503 ACCOUNT_BUSY` |
| `POST /accounts/:id/close` | `{ transferAccountId?, categoryId? }`: closes the account today, moving its balance to `transferAccountId`; answers `200 { account, closingTransfer }`, `closingTransfer` being the pair `{ from, to }`, or `null` when the balance was 0 (BAL-9, BAL-15) | `404`, `409 ACCOUNT_CLOSED` (the account or the destination), `409 ACCOUNT_HAS_FUTURE_TRANSACTIONS`, `409 CLOSING_BALANCE_OUT_OF_RANGE`, `422 TRANSFER_ACCOUNT_REQUIRED`, `422 CATEGORY_REQUIRED`, `422 TRANSFER_SAME_ACCOUNT`, `422 UNKNOWN_ACCOUNT`, `422 UNKNOWN_CATEGORY`, `422 COUNTERPART_BEFORE_STARTING_BALANCE` (D-114), `422 CATEGORY_NOT_ALLOWED`, `503 ACCOUNT_BUSY` |
| `POST /accounts/:id/reopen` | Reopens the account; answers it, as it is when it is open (BAL-14) | `404`, `503 ACCOUNT_BUSY` |
| `DELETE /accounts/:id` | Deletes an account whose only transaction is a starting balance of 0; `204` (BAL-12) | `404`, `409 ACCOUNT_HAS_GOAL` (GOL-8), `409 ACCOUNT_HAS_TRANSACTIONS`, `503 ACCOUNT_BUSY` |
| `POST /accounts/:id/forced-deletion/preview` | What a forced deletion would do, `{ transactions, counterparts, counterpartAccountIds }`; writes nothing | `404`, `409 ACCOUNT_HAS_GOAL` |
| `POST /accounts/:id/forced-deletion` | Deletes the account and its transactions, the other sides of its transfers becoming `REGULAR`; answers what it did, as the preview (BAL-12) | `404`, `409 ACCOUNT_HAS_GOAL`, `503 ACCOUNT_BUSY` |

The transactions of an account, under `/api/v1/transactions` (#74); transfers have routes of their own ([transfers § API](transfers.md#api)):

| Route | What | Errors |
| --- | --- | --- |
| `POST /transactions` | `{ accountId, date, amount, categoryId?, payeeId?, notes? }`: a `REGULAR` transaction; the user's rules fill the fields left out ([rules and payees flow](rules-payees.md#where-rules-run)); `kind` is refused with a `400` | `409 ACCOUNT_CLOSED`, `422 UNKNOWN_ACCOUNT`, `422 UNKNOWN_CATEGORY`, `422 UNKNOWN_PAYEE`, `422 DATE_BEFORE_STARTING_BALANCE` (BAL-6), `422 CATEGORY_NOT_ALLOWED`, `503 ACCOUNT_BUSY` |
| `GET /transactions/:id` | One transaction, with `transferAccountId` for a side of a transfer | `404 TRANSACTION_NOT_FOUND` |
| `PATCH /transactions/:id` | `{ date?, amount?, categoryId?, payeeId?, notes?, kind? }`; `null` clears a category, a payee or the notes; `kind: 'REGULAR'` converts an adjustment (BAL-11); `accountId` is refused with a `400` | `404`, `409 ACCOUNT_CLOSED`, `409 STARTING_BALANCE_READ_ONLY`, `409 KIND_NOT_CONVERTIBLE`, `422 UNKNOWN_CATEGORY`, `422 UNKNOWN_PAYEE`, `422 DATE_BEFORE_STARTING_BALANCE`, `422 CATEGORY_NOT_ALLOWED`, `422 PAYEE_NOT_ALLOWED`, `503 ACCOUNT_BUSY` |
| `DELETE /transactions/:id` | Deletes a transaction; a side of a transfer with the other side | `404`, `409 ACCOUNT_CLOSED`, `409 STARTING_BALANCE_READ_ONLY`, `503 ACCOUNT_BUSY` |
| `POST /transactions/search` | `{ accountIds?, kinds?, dateFrom?, dateTo?, categoryIds?, payeeIds?, amountMin?, amountMax?, text?, limit?, cursor? }`: the transactions that match every filter, newest first (date, then when written, then id), `limit` at a time (50 by default, at most 200), with `nextCursor` for the next page, `null` on the last | `400` |

A starting balance changes only through `PATCH /accounts/:id/starting-balance` and is deleted only with its account: every write on it through `/transactions/:id`, its notes included, answers `409 STARTING_BALANCE_READ_ONLY` (D-65). An empty `PATCH` body is no write: it answers the transaction as it is, a starting balance included, and changes not even `updatedAt`. An adjustment is edited and deleted like a `REGULAR` transaction, but has neither category nor payee until it is converted (D-69). An amount of 0 is accepted on a `REGULAR` transaction or an adjustment, not on a transfer ([transfers § Edge cases](transfers.md#edge-cases)). A transaction never changes account (D-145). `null` in `categoryIds` or `payeeIds` matches the transactions without one: `categoryIds: [null]` is the uncategorised view (CAT-3). `text` matches the notes, the bank's description and the imported payee, ignoring case, with `%` and `_` taken literally. The cursor is opaque; a cursor that cannot be read answers `400`. The search is a `POST` with the filters in a JSON body, and `GET /transactions/:id` the only read by path: the `QUERY` method stays deferred, for the reasons of [ADR-0010](../adr/0010-validation-with-zod.md#alternatives-considered), which all still hold. Notes are at most 500 characters after trimming, and empty notes are refused: `null` clears them. A NUL character, which PostgreSQL text cannot hold, is refused with a `400` in the notes, in `text` and in the cursor.

The tables leave out `409 DB_FOREIGN_KEY`, the answer when a row named in the body is deleted by another request between the check and the write (D-143); Swagger lists it on the routes concerned. The message of `ACCOUNT_CLOSED` names the closed account when it is not the one in the path: the account of a transaction, the other side's, or the destination of a closure. `counterpartAccountIds` lists each account once, in order of id. `ACCOUNT_HAS_GOAL` names every savings goal on the account, archived ones included, by name. An account of another user answers `404 ACCOUNT_NOT_FOUND` on every route, as one that does not exist (D-48); a transaction of another user answers `404 TRANSACTION_NOT_FOUND`, and an account, category or payee of another user in a body answers the `422` of an id that does not exist, naming the field (D-143). A `503 ACCOUNT_BUSY` carries `Retry-After`, in seconds; nothing was written, and the same request can be sent again. The statuses follow the convention of [architecture § Backend core modules](../architecture/overview.md#backend-core-modules) (D-140).

## Examples

### BAL-1 · A back-dated import changes the past balance

- **Given** account "Fineco", on-budget, opened with a starting balance of 1,000.00 dated 2026-03-01
- **When** on 2026-10-10 the March transactions are imported: −800.00 (rent) dated 2026-03-05 and +2,000.00 (salary) dated 2026-03-27
- **Then** the balance at 2026-03-04 is 1,000.00
- **And** the balance at 2026-03-05 is 200.00
- **And** the balance at 2026-03-31 is 2,200.00 (1,000 − 800 + 2,000)

### BAL-2 · Revaluation of an investment

- **Given** account "ETF portfolio", off-budget, type `INVESTMENT`, with a balance of 10,000.00 at 2026-10-30
- **When** the user sets its value at 2026-10-31 to 10,350.00
- **Then** an `ADJUSTMENT` of +350.00 dated 2026-10-31 is recorded on the account
- **And** the balance at 2026-10-31 is 10,350.00
- **And** the +350.00 counts towards Net Worth, not towards income

### BAL-3 · Reconciliation with a difference

- **Given** account "Checking" with a derived balance of 1,234.50 at 2026-10-31
- **When** on 2026-11-10 the user reconciles it with the bank's balance of 1,230.00 at 2026-10-31
- **Then** the preview shows a difference of −4.50
- **When** the user confirms
- **Then** an `ADJUSTMENT` of −4.50 dated 2026-10-31 is recorded, with no category
- **And** the balance at 2026-10-31 is 1,230.00

### BAL-4 · Reconciliation without a difference

- **Given** account "Checking" with a derived balance of 1,230.00 at 2026-10-31
- **When** the user reconciles it with the bank's balance of 1,230.00 at 2026-10-31
- **Then** no transaction is written

### BAL-5 · A starting balance is neither income nor spending

- **Given** no card account exists
- **When** the user opens account "Card", on-budget, with a starting balance of 200.00 dated 2026-10-01
- **Then** the account has one transaction of kind `STARTING_BALANCE`, +200.00, dated 2026-10-01, with no category
- **And** the balance at 2026-10-01 is 200.00
- **And** October's income does not include the 200.00

### BAL-6 · A transaction before the opening date

- **Given** account "Fineco" opened with a starting balance of 1,000.00 dated 2026-03-01
- **When** a transaction of −50.00 dated 2026-02-20 is created on the account
- **Then** it is rejected, because the starting balance already includes every movement before 2026-03-01

### BAL-7 · Edits and deletions need no recalculation

- **Given** account "Fineco" as at the end of BAL-1, with a balance of 2,200.00 at 2026-03-31
- **When** the −800.00 rent is deleted and, at the same moment, the salary is changed to +2,100.00
- **Then** the balance at 2026-03-31 is 3,100.00 (1,000 + 2,100)
- **And** the balance at 2026-03-04 is still 1,000.00

### BAL-8 · A debt account

- **Given** account "Mortgage", off-budget, type `LOAN`, opened with a starting balance of −150,000.00 dated 2026-01-01
- **And** account "Checking", on-budget, with a balance of 3,000.00 at 2026-01-31
- **When** a transfer of 1,000.00 from "Checking" to "Mortgage" is recorded on 2026-02-01
- **Then** the balance of "Mortgage" at 2026-02-01 is −149,000.00
- **And** the balance of "Checking" at 2026-02-01 is 2,000.00
- **And** the Net Worth of the two accounts is −147,000.00 both before and after the transfer

### BAL-9 · Closing an account with a balance

- **Given** today is 2026-11-01 in the user's time zone
- **And** account "Old savings", on-budget, with a balance of 300.00
- **And** account "Checking", on-budget
- **When** the user closes "Old savings" and moves its balance to "Checking"
- **Then** a transfer of 300.00 from "Old savings" to "Checking" dated 2026-11-01, with the notes "Closing account", is recorded, with no category
- **And** the balance of "Old savings" is 0.00 and the account is closed
- **And** its earlier balances, and the Net Worth history before 2026-11-01, are unchanged
- **When** a transaction dated 2026-11-05 is added to "Old savings"
- **Then** it is rejected, because the account is closed

### BAL-10 · A future-dated transaction

- **Given** today is 2026-11-09 in the user's time zone
- **And** account "Checking" with a balance of 1,000.00 at 2026-11-09
- **When** a transaction of −100.00 dated 2026-11-15 is added
- **Then** the current balance is 1,000.00
- **And** the balance at 2026-11-15 is 900.00

### BAL-11 · An adjustment converted into a regular transaction

- **Given** the `ADJUSTMENT` of −4.50 recorded in BAL-3
- **When** the user tries to give it the category "Bank › Fees"
- **Then** it is rejected, because an adjustment has no category
- **When** the user converts it into a `REGULAR` transaction with category "Bank › Fees"
- **Then** it is a `REGULAR` of −4.50 dated 2026-10-31 with that category
- **And** October's spending includes 4.50 in "Bank › Fees"
- **And** the balance at 2026-10-31 is still 1,230.00

### BAL-12 · Deleting an account

- **Given** account "Spare", opened with a starting balance of 0.00 and no other transactions
- **When** the user deletes it
- **Then** it is deleted with its starting balance
- **Given** account "Old card", with a transfer of 100.00 from "Checking" dated 2026-06-01
- **When** the user chooses the forced deletion of "Old card", shown with its warning
- **Then** "Old card" and all its transactions are deleted
- **And** the −100.00 on "Checking" becomes a `REGULAR` transaction with no `transferId`, and the balance of "Checking" does not change

### BAL-13 · On-budget is fixed at creation

- **Given** account "Deposit", on-budget
- **When** the user tries to make it off-budget
- **Then** it is rejected; to track it off-budget, the user closes it and opens a new off-budget account

### BAL-14 · Reopening a closed account

- **Given** account "Old savings", closed as in BAL-9
- **When** the user reopens it
- **Then** it is no longer closed and its history is unchanged
- **When** a transfer of 200.00 from "Checking" to "Old savings" dated 2026-12-01 is added
- **Then** it is accepted, and the balance of "Old savings" at 2026-12-01 is 200.00

### BAL-15 · Closing an account into an off-budget account

- **Given** today is 2026-11-01 in the user's time zone
- **And** account "Old checking", on-budget, with a balance of 300.00, and account "Brokerage", off-budget
- **When** the user closes "Old checking", moves its balance to "Brokerage" and gives the transfer the category "Savings › Investments"
- **Then** the −300.00 on "Old checking" has that category and the +300.00 on "Brokerage" has none
- **And** November's spending includes 300.00 in "Savings › Investments"

### BAL-16 · Editing the transactions of a closed account

- **Given** account "Old savings", closed on 2026-11-01 with a balance of 0.00, with a `REGULAR` −40.00 "Bookshop" dated 2026-09-12 and no category
- **And** a transfer of −100.00 from "Checking" to "Old savings" dated 2026-08-01
- **When** the user sets the category of the −40.00 to "Leisure › Books" and changes its notes
- **Then** both changes are saved, and the balances of "Old savings" do not change
- **When** the user changes its amount to −45.00, moves its date to 2026-09-13, or deletes it
- **Then** each change is rejected, with an invitation to reopen the account
- **When** the user changes the amount of the transfer's side on "Checking" to −120.00, or deletes it
- **Then** it is rejected, because the side on "Old savings" would change too
- **When** the user reopens "Old savings" and changes the −40.00 to −45.00
- **Then** it is saved, and the balance of "Old savings" from 2026-09-12 onwards is 5.00 lower
