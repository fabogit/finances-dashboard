# Rules and payees

How a bank's text becomes a clean payee, and how the user's rules set the payee, the category, the notes or a transfer. Payees and rules are what makes the import better with use: each correction in the preview can become a payee default or a rule. Models and fields are defined in the [data model](../domain/data-model.md); where rules run during an import is in the [import flow](import.md).

**Decisions:** D-12 (payees and rules in the MVP), D-13 (category sources: rules, payee default, bank mapping), D-22 (payee from a template column or from cleanup and rename rules; proposals, never silent), D-23 (ordered rules, the first that sets a field wins; applied in every preview and, on request with a preview, to existing transactions; never automatically to history), D-29 and D-76 (category deletion moves or removes rule actions and payee defaults), D-48 (every query scoped to the user), D-72 (transfers have no payee; rules mark transfers with their own action), D-79 (names ignore case and surrounding spaces), D-91 (merging and deleting payees; rules that reference a deleted payee or account), D-92 (cleanup patterns), D-93 (operators), D-94 (rules on transactions entered by hand), D-95 (conditions and actions as rows with foreign keys), D-96 (no category on an off-budget account), D-158 (the lists of the cleanup are the template's, and what it does to a payee column), D-159 (the order of the locks, and the payee lock), D-161 (the engine, the syntax of "matches" and the limits of a rule), D-162 (applying rules to existing transactions), D-163 (the bank's category is kept on the transaction).

## Behaviour

### Payees

A payee is the clean name of who was paid or who paid, such as "Esselunga" (D-12). It can carry a default category (`Payee.defaultCategoryId`), proposed for its transactions when no rule sets one (D-13). Payee names are unique per user, ignoring case and surrounding spaces (D-79). A transfer has no payee (D-72).

A payee is created by the user, or from the import preview when the user accepts a proposed new payee (D-22). Renaming a payee renames it on all its transactions, since they reference it.

A payee can be merged into another, or deleted. Both show a preview of the counts first, like category deletion (D-29), and change nothing until the user confirms (D-91).

- **Merge** into a target payee, such as "ESSELUNGA SPA", created by mistake, into "Esselunga": its transactions, the rule conditions and the rule actions that reference it move to the target. A list "one of" that already holds the target keeps it once. The target keeps its own default category, and takes the merged payee's only when it has none (RUL-11).
- **Delete**, such as "Bar Centrale" after the bar closed: its transactions get no payee and keep their imported payee, so the bank's name is still visible. The preview suggests merging it instead. What the rules do is in [What rules reference](#what-rules-reference) (RUL-12).

### Imported payee

The imported payee (`Transaction.importedPayee`) is the bank's text for who was paid, before rules rename it (D-22). It comes from the template's payee column when the file has one, otherwise from the description, after a deterministic cleanup in the core (`src/modules/payees/imported-payee.ts`, D-158):

| | From the description | From the payee column |
| --- | --- | --- |
| The prefixes of the template, such as "PAGAMENTO POS", "ADDEBITO SDD", "BONIFICO A FAVORE DI" | removed | removed |
| Card numbers ("CARTA *5678"), dates ("03/10", "03/10/2026"), standalone numeric codes ("1234") | removed | kept |
| Spaces | collapsed and trimmed | collapsed and trimmed |

"PAGAMENTO POS ESSELUNGA MILANO 1234 CARTA *5678 03/10" becomes "ESSELUNGA MILANO". In a payee column the bank already took the name out of its description, so a number belongs to the name: "Bar 2000" stays. In a description nothing tells a name's number from a code: "BAR 2000" becomes "BAR", and a rule on the description can still tell the two.

**The lists of the template.** What a bank writes around a name changes from bank to bank, so the core knows no wording: each import template holds the ones of its bank, in two lists of plain text, the prefixes and the generic wordings (D-158). They start empty and the user fills them; the [routes of the templates](import.md#api) accept at most 50 entries in a list and 100 characters in an entry. With empty lists, or with no template, only what holds for every bank is cleaned: "PAGAMENTO POS ESSELUNGA MILANO 1234 CARTA *5678 03/10" becomes "PAGAMENTO POS ESSELUNGA MILANO", and a rename rule such as "imported payee contains ESSELUNGA → payee Esselunga" still gives the right payee. The one word in the code is "CARTA", removed only before the number of a card ("*5678").

**Prefixes** are compared ignoring case, by whole words, at the start of the text and from the longest, so with "ADDEBITO DIRETTO" and "ADDEBITO DIRETTO DISPOSTO A FAVORE DI" in the list, "ADDEBITO DIRETTO DISPOSTO A FAVORE DI TIM" becomes "TIM"; "PAGAMENTO POS" does not touch "PAGAMENTO POSTALE". One can follow another: "STORNO PAGAMENTO POS ZALANDO" becomes "ZALANDO", the payee of the purchase.

**Generic wordings.** Some texts name nobody, such as "Stipendio O Pensione". They are recognised ignoring case and before the prefixes are removed: first on the whole text, which is kept as it is; then, in a description only, on the text without its numbers, dates and cards, which is what is kept: "STORNO PAGAMENTO POS 1234 CARTA *5678" becomes "STORNO PAGAMENTO POS". So a rule can use them ("imported payee is Stipendio O Pensione → category Income › Salary"); the cleanup marks them as generic, so that the preview proposes no new payee from them. They are never compared with the start of a text: "Stipendio O Pensione Acme" is not one.

A change of the lists counts from the next import: the transactions already imported keep their imported payee, and a rule that tests the whole of it may no longer match the new ones. Duplicates do not depend on it, because the [exact hash](import.md#the-exact-hash) reads the description as it is in the file.

After the MVP, the system can suggest entries for the lists from the user's data: words that recur in most descriptions, and the parts the user removes when renaming a payee. Suggestions are proposals the user accepts, never applied on their own (D-22, #125, [roadmap](../product/roadmap.md#milestones)).

### Rules

A rule has conditions and actions (D-23):

- **Conditions:** all must hold, or at least one (`Rule.conditionsOp`). Each condition is a field, an operator and a value. The fields: the description, the imported payee, the payee, the amount, the account, the bank's category, the date.
- **Actions:** set the payee, set the category, set the notes, mark as a transfer to an account. A rule has at least one action whenever its actions are sent, on creation or later; it can lose them through a deletion ([What rules reference](#what-rules-reference)).

The operators are Actual Budget's, without "is approximately" and with "starts with", since bank descriptions usually start with the operation type (D-93, `RuleOperator`):

| Field | Operators |
| --- | --- |
| description, imported payee, bank's category | is, is not, contains, does not contain, starts with, one of, not one of, matches (a regular expression) |
| payee, account | is, is not, one of, not one of |
| amount | is, is between (both ends included), greater than, less than; on the signed amount, or on money in or money out only, as a positive number |
| date | is, before, after |

Text is compared ignoring case, as in Actual Budget: "contains esselunga" matches "PAGAMENTO POS ESSELUNGA". A regular expression that is not valid is rejected when the rule is saved (RUL-9).

**A missing value.** A transaction without the text that a condition tests, such as one entered by hand, matches no operator on it, not even "is not" or "does not contain": a rule on the bank's texts is about transactions that have them. The payee is different: "is not" and "not one of" hold on a transaction with no payee, which is how a rule finds those still without one (D-161).

**Regular expressions** ("matches") have the syntax of [RE2](https://github.com/google/re2/wiki/Syntax) (D-161): no lookahead, lookbehind nor backreference, and `\b` knows ASCII letters only. They match any part of the text, unless anchored with `^` and `$`. The time RE2 takes grows in proportion to the text, whatever the expression; with the engine of JavaScript a few characters, such as `(a+)+$`, could block the core for seconds. An expression written to be slow still takes over 10 ms on a long text, so the core lets the other requests run between two expressions, and compiles an expression again after a millisecond of work, which frees the memory it took. An expression has at most 200 characters, and 300 instructions once compiled, since repetitions multiply: a text of 200 characters has about 200, `(x{100}){9}` about 900.

**Limits of a rule** (D-161): 20 conditions, 200 characters for a text, and 100 values in the whole rule, counting the texts, the payees and the accounts of all its conditions, whatever the operator; amounts and dates do not count. The largest rule fits in the 100 kB of a JSON body. A longer "one of" can be split into two rules; a longer "not one of" cannot, since each half would match the values of the other.

The conditions are answered in the order the user gave them (`RuleCondition.position`), which has no effect on the evaluation. The payees or the accounts of a list are a set, answered in order of id.

Letters are compared as they are written: "è" as one character and as "e" with a combining accent look the same and are different texts, in a rule as in a name (D-79). The reader of the bank files gives their texts one form ([import flow](import.md#reading-a-file)); names and rule values from the API are a point of the review of M3 ([#100](https://github.com/fabogit/finances-dashboard/issues/100)).

### Evaluation: the first rule wins, field by field

Rules are evaluated in the user's order (`Rule.position`). For each field, the **first** rule that sets it wins; a later rule can still set other fields (D-23). Each rule sees the fields set by the rules before it, so a rule can rename the payee and a later rule can use that payee to set the category.

With these rules:

1. imported payee contains "ESSELUNGA" → payee "Esselunga";
2. payee is "Esselunga" and amount less than −150.00 → category "Food › Big shopping";
3. payee is "Esselunga" → category "Food › Groceries";

a payment of −180.00 with the imported payee "ESSELUNGA MILANO" gets payee "Esselunga" from rule 1 and category "Food › Big shopping" from rule 2; rule 3 matches but the category is already set (RUL-5).

The preview shows, for each field, which rule set it (D-13).

On a transaction of an off-budget account a "set category" action does nothing: such transactions have no category (D-96).

### Where rules run

- **In every import preview**, on every row that can be read, for 30 seconds at most (D-23, D-172, [import flow](import.md#payee-and-category-of-each-row)). They run after the payee is looked for by name, as in Actual Budget, so a condition on the payee sees it; a payee that is only proposed does not exist yet, and for them the row has none.
- **On existing transactions, on request**: the user selects some rules (or all) and a set of transactions; the system shows what would change, field by field, and changes nothing until the user confirms (D-23, [below](#on-existing-transactions)). Rules never run by themselves on history.
- **When the user creates a transaction by hand:** rules run and fill only the fields the user left empty. Editing a transaction does not run them (D-94, RUL-10). A payee's default category is not used here: only the import proposes it (D-13).

"Transfer to" acts only in the import, which suggests the transfer; on existing transactions and on one entered by hand it does nothing (D-162).

### On existing transactions

A preview, then a confirmation that names the transactions one by one (D-162):

- **What is read:** the `REGULAR` transactions that match the filters of the [search](balances.md#api). A starting balance, an adjustment or a side of a transfer never changes.
- **What is shown:** for each transaction that would change, its account, date, amount, bank description and imported payee, so that the user can tell which one it is, then each field with its value now, the new value and the rule that sets it. A rule replaces a value already set, by hand too: the user sees it before confirming. A transaction that would stay the same is not shown.
- **Pages.** `limit` counts the changes shown, 50 by default and 500 at most; each request reads 500 transactions at most, and evaluates them for 3 seconds at most, or for one transaction if that one takes longer: only expressions written to be slow come to that. So a page can show fewer changes than the limit, or none, and not be the last: the last is the one whose `nextCursor` is `null`, and it can be empty. `evaluated` says how many transactions the request went through. A page can be confirmed before the next is asked for: nothing is shown twice nor skipped.
- **Confirmation:** at most 500 transactions, so a page is always confirmed with one request, each with the `version` that the preview gave it, a fingerprint of the transaction and of its new values. If a transaction changed meanwhile, or the rules now give it something else, nothing is written and the answer is `409 PREVIEW_OUTDATED`. All the changes are written in one database transaction, on closed accounts too, since no balance changes (D-115). It has no limit of time: the changes of a page cost no more to evaluate again than the page did.

### Proposals in the preview

The system proposes, never decides (D-22):

- a new payee, for an imported payee that matches none, unless it is a generic wording of the template or is over 100 characters, the most of a name ([import flow](import.md#payee-and-category-of-each-row));
- a payee's default category, when the user gives a row with that payee a category;
- a rule, when the user renames a payee or sets a category in a way a rule could repeat, such as "imported payee contains ESSELUNGA → payee Esselunga".

The server proposes the new payees with the preview. The other two depend on what the user is editing, so the client proposes them, from the payee and the category of the row and their sources (D-172). Accepted proposals are saved with the confirm of the import, in the same database transaction.

### What rules reference

A rule's conditions and actions can reference a payee, a category or an account. When one of these is deleted:

- **a category:** "set category" actions move to the target category, or are removed with no target; a rule left without actions is kept and shown as having none (D-29, D-76);
- **a payee or an account** (D-91):
  - an **action** that sets it ("set payee", "transfer to") is removed; a rule left without actions is kept and shown as having none, as for categories (D-76);
  - a **condition** on it stays, shown as "deleted payee" or "deleted account", so the rule is not lost and the user decides what to do with it. It is evaluated as a payee or account that no transaction has: "is" and "one of" never hold, "is not" and "not one of" always hold. Removing the condition instead would leave a rule that matches everything;
  - from a list "one of" or "not one of", only that value is removed; the condition is shown as deleted only when its list is empty.

  **Changing such a rule.** What is not sent stays as it is: a change of the actions, or of "all" into "at least one", leaves the condition on the deleted payee, and a change of the conditions leaves a rule without actions without them. A condition that is sent needs a payee or an account that exists, and actions that are sent need at least one: so a rule sent back exactly as it was read is refused, on the field that the user has to choose. The user picks another payee, removes the condition, or, if it is the only one, deletes the rule. Removing a condition from a rule whose conditions must all hold makes it match more transactions; only the user does it, never the system.

  An account is deleted when it has no transactions, or by a forced deletion ([balances flow](balances.md#closing-and-deleting-an-account)). A closed account keeps its rules, but a transfer to it is not suggested while it is closed; reopened, its rules work again (RUL-13).

Every reference is a foreign key (D-95): conditions (`RuleCondition`, with `RuleConditionReference` for payees and accounts) and actions (`RuleAction`) are rows of their own, so a deletion finds every rule that points to what is deleted, and the database rejects a reference to a row that does not exist.

### Concurrent writes

A write that locks rows of more than one kind takes them in one order, in the whole core (D-159): **accounts, the user's list of rules, categories, payees, import templates (D-166), then the transactions or the rules it changes**, each kind in order of id. Categories come before payees because the deletion of a category locks it and then changes the payees that have it as default (D-141): a merge that locked its payees first, and then gave the target a default category, would deadlock with it. That deletion changes its transactions before the payees, in no order of id: it is safe because it holds the categories, and whoever locks payees or those transactions has locked their categories first.

The confirmation of a merge or of a deletion takes, in its database transaction, the **payee lock** (`PayeesRepository.withRemoval`, `src/modules/payees/payee-lock.ts`):

1. the user's list of rules (below), since it changes rules;
2. the default category of the payee and the categories of its transactions, in `FOR KEY SHARE`: none of them is deleted meanwhile;
3. the payee in `FOR UPDATE` and the target of a merge in `FOR NO KEY UPDATE`, in order of id, so that two crossed merges queue instead of deadlocking. A second merge into the same target, or a change of it, waits; a new transaction on it does not;
4. the transactions of the payee, in order of id, the order in which the link of a transfer takes them.

The categories are read again once the payee is locked. If a write that was first brought a new one, everything starts over, once.

Every write that points to a payee reads its row through the foreign key, which conflicts with `FOR UPDATE`. So a transaction, a rule condition or a rule action written on the payee meanwhile is never lost with it:

- written before the lock, or still running: the merge or the deletion waits for it, then moves or clears it with the rest;
- written after: it waits, then fails, since the payee no longer exists.

No account is locked: a payee enters no balance, so the transactions of a closed account change too (as in BAL-16).

**The list of rules** (`lockRuleList`, `src/modules/rules/rule-lock.ts`) is a lock on the row of the user, `FOR NO KEY UPDATE`, since an empty list has no row of its own. Every write of a rule takes it, so that two rules never get the same position and two moves both hold. A write also keeps, in `FOR KEY SHARE`, the accounts, the categories and the payees that the rule names, and checks under these locks that they exist: a rule sent during a merge finds the payee gone (`422 UNKNOWN_PAYEE`), and one written just before it is moved to the target.

**The confirmation on existing transactions** runs the rules before it locks anything, so that no account waits for them. Then it takes the [account lock](balances.md#concurrent-writes) of the accounts of the transactions, the categories that the transactions have, the categories and the payees that it sets, then the transactions in order of id, and compares each with the one that was evaluated: after an edit, a merge or a deletion that came first it answers `409 PREVIEW_OUTDATED`. A transaction that is already gone when the confirmation reads it, before the locks, is an id that does not exist, `422 UNKNOWN_TRANSACTION` (D-143); one that goes between that read and the locks is a `409`.

**A transaction entered by hand** takes the account lock after reading the rules. If what a rule sets is deleted in between, the rules are read again, once: the user named nothing wrong.

A wait longer than three seconds, or a deadlock that the database breaks, writes nothing and answers `503` with the code of the area (`PAYEE_BUSY`, `RULES_BUSY`, or `ACCOUNT_BUSY` for the transactions) and `Retry-After` (D-140); the same request can be sent again. The order does not rule out every deadlock, only the common ones. Changing a payee takes its row, then its new default category through the foreign key, and the deletion of a group that holds the old default and the new one takes them in the opposite order. The forced deletion of an account takes its transactions in the order the database finds them (D-147).

## Invariants

- Payee names are unique per user, ignoring case and surrounding spaces (RUL-7).
- For each field, the first rule in the user's order that sets it wins; later rules can still set other fields (RUL-5).
- Rules change existing transactions only on request, after a preview (RUL-6).
- No payee, payee default or rule is created without the user's acceptance (RUL-4).
- No rule or payee points to a deleted category (CAT-5, CAT-6).
- No rule action points to a deleted payee or account; a condition on one is kept and never matches it (RUL-12, RUL-13).
- Merging or deleting a payee changes nothing before the user confirms the preview (RUL-11, RUL-12).
- A rule never replaces a value without the user seeing the change and confirming it (RUL-6), and on a transaction entered by hand it never touches a field the user filled (RUL-10).

## Edge cases

- **Two rules set the same field:** the first in the user's order wins; the preview shows which rule set it (RUL-5).
- **A rule that matches nothing:** it is harmless; no automatic clean-up.
- **A rule with an invalid regular expression:** rejected when it is saved, never at import.
- **Moving a rule** names the rule it goes before, or none for the end, and changes `Rule.position` of the rules between the old and the new place; positions stay unique per user. Deleting a rule leaves a gap, which has no effect.
- **The imported payee is empty after cleanup** (a description made only of a prefix and numbers): the row has no imported payee, and only rules on the description can set its payee.
- **A description that is only a generic wording of the template**, with or without numbers, dates and cards ("STORNO PAGAMENTO POS 1234 CARTA *5678"): the wording stays in the imported payee, without them, unlike one made only of a prefix.
- **A payee merged into itself:** rejected; the target is another payee of the same user.
- **A rule whose only condition is on a deleted payee:** it stays and never matches with "is"; the user fixes or deletes it (RUL-12).
- **A rule that marks a transfer, on a transaction entered by hand or on existing ones:** the action does nothing, and the other actions of the rule hold (D-162). The user makes the transfer directly ([transfers flow](transfers.md#creating-a-transfer)).
- **A regular expression that a later version of the library refuses:** its condition stops matching; the other rules keep working.

## Divergences from Actual Budget

1. **The first rule wins, field by field, in the user's order.** Actual Budget runs every matching rule in three stages (pre, default, post) ranked automatically from the most general to the most specific, and a later action overwrites an earlier one. Here the order is the one the user sees, and the first rule that sets a field wins (D-23).
2. **Payee defaults instead of learned category rules.** Actual Budget creates category rules automatically when the user categorises a payee; here the preview proposes a payee default or a rule, and saves nothing silently (D-22).
3. **No transfer payees.** Rules mark a transfer with an action, not with a payee (D-72).
4. **Rules run only when a transaction is created by hand,** filling the empty fields. Actual Budget also runs them when a transaction is edited (D-94).
5. **Operators:** "starts with" is added, "is approximately" is not offered (D-93); "matches" has the syntax of RE2, not that of JavaScript (D-161). "Not one of" holds on a transaction with no payee, like "is not"; in Actual Budget it does not (D-161). A transaction without a text matches no operator on it (D-161).
6. **Conditions and actions are rows with foreign keys.** Actual Budget stores them as JSON on the rule (D-95).
7. **The bank's category** is kept on the transaction and can be a condition; Actual Budget has no such field (D-163).
8. **Merging and deleting payees update the rules.** Actual Budget redirects a merged payee to its target and leaves rules untouched on deletion; here the references move, actions to a deleted payee are removed, and conditions on it are shown as deleted (D-91).
9. **In an import, a new payee is none for the rules.** Actual Budget has already created it when they run, so a condition "is not" or "one of" on the payee compares the new one; here it exists only if the user accepts it (D-22, [import flow](import.md#divergences-from-actual-budget)).

## API

The routes of the payees, under `/api/v1`; Swagger (`/docs`) has every schema. Errors use the format of the exception filter, with the code in `error`; a request that is not valid is a `400` whose message starts with the path of the field.

| Route | What | Errors |
| --- | --- | --- |
| `GET /payees` | Every payee of the user, by name, with no pages: a few hundred small rows, all needed to choose one | — |
| `POST /payees` | `{ name, defaultCategoryId? }`: a payee | `409 PAYEE_NAME_TAKEN`, `422 UNKNOWN_DEFAULT_CATEGORY`, `503 PAYEE_BUSY` |
| `PATCH /payees/:id` | `{ name?, defaultCategoryId? }`: renames it, sets or (with `null`) clears its default category | `404 PAYEE_NOT_FOUND`, `409 PAYEE_NAME_TAKEN`, `422 UNKNOWN_DEFAULT_CATEGORY`, `503 PAYEE_BUSY` |
| `POST /payees/:id/merge/preview` | `{ targetPayeeId }`: the counts, and the default category the target would have; writes nothing | `404`, `422 UNKNOWN_MERGE_TARGET`, `422 MERGE_TARGET_IS_SELF` |
| `POST /payees/:id/merge` | `{ targetPayeeId }`: merges; answers what it did | as the preview, and `503 PAYEE_BUSY` |
| `POST /payees/:id/deletion/preview` | No body: the counts and the warnings; writes nothing | `404` |
| `POST /payees/:id/deletion` | No body: deletes; answers what it did | `404`, `503 PAYEE_BUSY` |

The table leaves out `409 DB_FOREIGN_KEY`, the answer when the default category is deleted by another request between the check and the write (D-143); Swagger lists it on the routes concerned.

A merge and a deletion are two operations (D-91), not one with an optional target as for categories, so that a client that forgets the target gets a `400` instead of deleting the payee.

The counts are `transactions`, `rules` (the distinct rules that test the payee, set it, or both), `ruleConditions` and `ruleActions`. The `warnings` of a deletion: `RULE_ACTIONS_REMOVED`, `RULES_LEFT_WITHOUT_ACTIONS`, `CONDITIONS_ON_DELETED_PAYEE` for a condition that tests no other payee, and, only in the preview, `MERGE_SUGGESTED` when something points to the payee.

The routes of the rules:

| Route | What | Errors |
| --- | --- | --- |
| `GET /rules` | Every rule of the user, in order, with no pages | — |
| `POST /rules` | `{ conditionsOp, conditions, actions }`: a rule, after the last one | `422 UNKNOWN_PAYEE`, `UNKNOWN_ACCOUNT`, `UNKNOWN_CATEGORY`, `503 RULES_BUSY` |
| `PATCH /rules/:id` | The same fields, each optional: a list that is sent replaces the whole list | `404 RULE_NOT_FOUND`, and as `POST` |
| `DELETE /rules/:id` | Deletes it; the transactions it changed stay as they are | `404 RULE_NOT_FOUND`, `503 RULES_BUSY` |
| `POST /rules/:id/move` | `{ beforeRuleId }`, `null` for the end: answers every rule in the new order | `404 RULE_NOT_FOUND`, `422 UNKNOWN_RULE`, `503 RULES_BUSY` |
| `POST /rules/application/preview` | `{ ruleIds, …filters, limit?, cursor? }`, with `ruleIds: null` for every rule: a page of what would change; writes nothing | `422 UNKNOWN_RULE` |
| `POST /rules/application` | `{ ruleIds, items: [{ transactionId, version }] }`: changes those transactions, all or none | `409 PREVIEW_OUTDATED`, `422 UNKNOWN_RULE`, `UNKNOWN_TRANSACTION`, `503 ACCOUNT_BUSY` |

A condition has its `field`, its `operator` and the value of the field: `values` for a text, `payeeIds`, `accountIds`, `amount` with `amountTo` for a range, or `date`. In an answer an empty `payeeIds` or `accountIds` is a condition on what was deleted; sent, it is a `400`. A closed account is accepted.

What belongs to another user answers `404` in the path, and the `422` of an id that does not exist in a body (D-48, D-143). No message holds a regular expression, a text of the bank or the name of a payee.

## Examples

### RUL-1 · Deterministic cleanup

- **Given** a template with no payee column, and with the prefixes "PAGAMENTO POS" and "ADDEBITO SDD"
- **When** the rows "PAGAMENTO POS ESSELUNGA MILANO 1234 CARTA *5678 03/10", "PAGAMENTO POS ESSELUNGA VIA FARINI 0099 CARTA *5678 17/10" and "ADDEBITO SDD NETFLIX.COM" are previewed
- **Then** their imported payees are "ESSELUNGA MILANO", "ESSELUNGA VIA FARINI" and "NETFLIX.COM"

### RUL-2 · Rename rules

- **Given** the rules "imported payee contains ESSELUNGA → payee Esselunga" and "imported payee contains NETFLIX → payee Netflix"
- **When** the rows of RUL-1 are previewed
- **Then** their payees are "Esselunga", "Esselunga" and "Netflix"

### RUL-3 · The template's payee column wins over the description

- **Given** a template that maps a payee column, and with the prefix "BONIFICO DISPOSTO A FAVORE DI"
- **When** a row with description "PAGAMENTO POS 1234 CARTA *5678" and payee column "Esselunga Milano" is previewed
- **Then** its imported payee is "Esselunga Milano", and the description is not read for it
- **When** the payee column is "Bonifico Disposto A Favore Di Condominio Immaginario"
- **Then** the imported payee is "Condominio Immaginario"
- **When** the payee column is "Bar 2000"
- **Then** the imported payee is "Bar 2000"

### RUL-4 · Proposals, never silent

- **Given** no payee named "Bar Centrale"
- **When** a row with the imported payee "BAR CENTRALE" is previewed
- **Then** the preview proposes a new payee "BAR CENTRALE"
- **When** the user declines it and confirms
- **Then** the transaction has no payee and keeps the imported payee "BAR CENTRALE"
- **And** no payee was created

### RUL-5 · The first rule wins, field by field

- **Given** the three rules of [Evaluation](#evaluation-the-first-rule-wins-field-by-field), in that order
- **When** a row with the imported payee "ESSELUNGA MILANO" and amount −180.00 is previewed
- **Then** its payee is "Esselunga", set by rule 1
- **And** its category is "Food › Big shopping", set by rule 2
- **When** a row with the same imported payee and amount −60.00 is previewed
- **Then** its category is "Food › Groceries", set by rule 3

### RUL-6 · Applying rules to existing transactions

- **Given** 40 transactions with the imported payee "ESSELUNGA MILANO" and no payee
- **When** the user creates the rule "imported payee contains ESSELUNGA → payee Esselunga"
- **Then** the 40 transactions are unchanged
- **When** the user asks to apply the rule to existing transactions
- **Then** the preview shows the 40 transactions and their new payee
- **And** nothing changes until the user confirms

### RUL-7 · Payee names ignore case

- **Given** payee "Esselunga"
- **When** the user creates payee "esselunga "
- **Then** it is rejected
- **When** a row with the imported payee "ESSELUNGA" is previewed and no rule sets its payee
- **Then** its payee is "Esselunga"

### RUL-8 · A rule marks a transfer

- **Given** accounts "Checking" and "Deposit", and the rule "description contains GIROCONTO → transfer to Deposit"
- **When** the "Checking" row "GIROCONTO VERSO DEPOSITO", −500.00, is previewed
- **Then** it is a suggested transfer to "Deposit", with no payee
- **And** it becomes a transfer only if the user confirms it

### RUL-9 · Operators

- **Given** the rule "description starts with pagamento pos → category Food › Groceries"
- **When** a row with description "PAGAMENTO POS ESSELUNGA MILANO" is previewed
- **Then** its category is "Food › Groceries"
- **When** the user saves a rule with the condition "description matches `ESSELUNGA(`"
- **Then** it is rejected, because the regular expression is not valid

### RUL-10 · Rules on a transaction entered by hand

- **Given** the rules "payee is Esselunga → category Food › Groceries" and "payee is Esselunga → notes Weekly shopping"
- **When** the user creates by hand a transaction with payee "Esselunga", category "Home › Utilities", and no notes
- **Then** its category is "Home › Utilities" and its notes are "Weekly shopping"
- **When** the user then changes its payee to "Bar Centrale"
- **Then** its category and notes do not change

### RUL-11 · Merging a payee

- **Given** payee "Esselunga" with default category "Food › Groceries", and payee "ESSELUNGA SPA" with default category "Home › Utilities" and 12 transactions
- **And** the rules "imported payee contains ESSELUNGA SPA → payee ESSELUNGA SPA" and "payee is ESSELUNGA SPA and amount less than −150.00 → category Food › Big shopping"
- **When** the user asks to merge "ESSELUNGA SPA" into "Esselunga"
- **Then** the preview shows 12 transactions and 2 rules, and nothing has changed
- **When** the user confirms
- **Then** the 12 transactions have payee "Esselunga"
- **And** the rules set payee "Esselunga" and test "payee is Esselunga"
- **And** "Esselunga" keeps default category "Food › Groceries"
- **And** "ESSELUNGA SPA" no longer exists

### RUL-12 · Deleting a payee

- **Given** payee "Bar Centrale" with 8 transactions
- **And** the rules "imported payee contains BAR CENT → payee Bar Centrale", "payee is Bar Centrale → category Food › Bar" and "payee is one of Bar Centrale, Caffè Roma → notes Breakfast"
- **When** the user deletes "Bar Centrale" and confirms the preview
- **Then** the 8 transactions have no payee and keep the imported payee "BAR CENTRALE"
- **And** the first rule has no actions and is shown as such
- **And** the second rule shows its condition as "deleted payee", and never sets "Food › Bar"
- **And** the third rule tests "payee is one of Caffè Roma"
- **When** a row with the imported payee "BAR CENTRALE" is previewed
- **Then** no rule sets its payee, and the preview proposes a new payee "BAR CENTRALE"

### RUL-13 · Rules that reference an account

- **Given** account "Deposit", and the rules "description contains GIROCONTO → transfer to Deposit" and "account is Deposit → category Savings › Interest"
- **When** "Deposit" is closed
- **Then** both rules are unchanged, and a "GIROCONTO" row on "Checking" is not suggested as a transfer
- **When** "Deposit" is reopened
- **Then** the "GIROCONTO" row is suggested as a transfer to "Deposit" again
- **When** "Deposit" is deleted with a forced deletion
- **Then** the first rule has no actions, and the second shows its condition as "deleted account"
