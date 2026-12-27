# Categories

How transactions and budget amounts are classified: category groups that contain categories, exactly two levels, and "uncategorised" as the absence of a category. Deleting a category moves everything that pointed to it. Models and fields are defined in the [data model](../domain/data-model.md).

**Decisions:** D-27 (groups and categories as two models; transactions and budgets only on categories; exactly two levels), D-28 (uncategorised is `null`; `systemKey` only to recognise bootstrap categories; no protected categories), D-29 (deletion moves transactions, payee defaults and rule actions to a chosen category or to `null`, deletes monthly budgets with a warning, and previews the counts first), D-48 (every query scoped to the user), D-62 (optional 50/30/20 classification), D-74 (income groups), D-75 (category names unique per group, case-insensitive), D-76 (a rule action with no target is removed), D-77 (deleting a group), D-79 (names ignore case and surrounding spaces), D-95 (template category mappings follow a category deletion), D-97 (uncategorised transactions count by sign), D-140 (error statuses), D-141 (the category lock), D-142 (a group's side is fixed; the 50/30/20 classification only on spending), D-143 (a reference in the body answers `422`).

## Behaviour

### Groups and categories

A `CategoryGroup` is a container, such as "Home". A `Category` belongs to exactly one group, such as "Home › Utilities". Transactions (`Transaction.categoryId`), monthly budgets (`MonthlyBudget.categoryId`), payee defaults (`Payee.defaultCategoryId`) and rule actions reference categories, never groups. A category cannot contain other categories: the schema has no parent on `Category`, so a third level cannot be written (D-27).

A category can move to another group; its transactions, budget amounts, payee defaults and rules follow it unchanged. It cannot move between an income group and a spending group ([Income categories](#income-categories)).

A category can carry a 50/30/20 classification, `Category.expenseType`: `NEEDS`, `WANTS` or `SAVINGS`, or `null` when not classified (D-62). It classifies spending, so only a category of a spending group can carry one: setting it on a category of an income group is refused (D-142). The view that reads it is defined in the analytics and budget flows.

Groups and categories are listed by name, ignoring case: the groups, and the categories within each group ([Divergences](#divergences-from-actual-budget)).

### Uncategorised

A transaction without a category has `Transaction.categoryId` = `null` (D-28). There is no special "Uncategorized" category to create, protect or translate; analytics show `null` as a separate entry, and uncategorised transactions have a view of their own: the transaction search with `categoryIds: [null]` ([balances § API](balances.md#api)). A category the user names "Uncategorized" is allowed: it is a name like any other, and `null` stays the only uncategorised. Transfers between two on-budget accounts are always uncategorised (D-28, [transfers](transfers.md#category)).

### Bootstrap categories

A new user starts with a set of groups and categories created by the bootstrap; each has a `Category.systemKey` so the system can recognise it (for translations or default rules). The key does not protect it: the user can rename, move or delete any category (D-28). Which ones the bootstrap creates is one list, `backend-core/src/common/bootstrap-categories.ts`, which the seed uses too ([seed § Bootstrap categories](../development/seed.md#bootstrap-categories), D-134).

### Income categories

A group is either an income group or a spending group (`CategoryGroup.isIncome`), chosen when it is created and fixed from then on: changing the side of a group with transactions would turn past income into spending, which the rules below forbid for a move and a deletion (D-142, as `isOnBudget` for an account, D-64). Income, for the budget's percentage of income and for the analytics, is the transactions in the categories of income groups, not the positive amounts: a refund of +30.00 on "Shopping" reduces Shopping's spending and is not income (D-74). Only an uncategorised transaction counts by its sign, under an "Uncategorized" entry of its own (D-97, [analytics](analytics.md#income-or-spending)).

- A user can have several income groups, such as "Work" and "Investments", and can delete any of them.
- A category never moves between an income group and a spending group, and a deletion never moves an income category's contents to a spending category, or the reverse: past income would become spending (D-74, as in Actual Budget).

### Names

Names are stored without leading and trailing spaces, from 1 to 100 characters, and compared ignoring case (D-79). Group names are unique per user (D-27, D-48): "Home" and "home" cannot both be groups. Category names are unique within their group: "Other" can exist in "Home" and in "Car", but "Home" cannot hold both "Other" and "other" (D-75). Because a name alone can be ambiguous, categories are shown as "Group › Category", and mappings refer to them by ID.

### Deleting a category

1. **Preview.** The user asks to delete a category and chooses a target category or none. The system answers with the counts of what points to the category: transactions, monthly budgets, payee defaults, rule actions and import template mappings. Nothing changes yet (D-29, D-95).
2. **Confirm.** In one database transaction:
   - transactions move to the target, or to `null`;
   - payee defaults move to the target, or to `null`;
   - rule actions that set the category move to the target; with no target, they are removed (see below);
   - import template mappings of a bank category to this category move to the target; with no target, they are removed, and the bank's value maps to nothing (D-95);
   - the category's monthly budgets are deleted; the warning was in the preview;
   - the category is deleted.

The writes run in that order, because each foreign key to the category must be gone before the category is. The confirmation does not reuse the counts of the preview: it checks the target again and answers the counts of what it actually moved, removed or deleted, which differ from the preview's if something was written in between (D-29).

The target belongs to the same user, is not the category being deleted, and is on the same side of the income/spending line (D-74). The preview and the confirmation refuse a target that breaks a rule, before anything is written.

With no target, a rule action "set category" that pointed to the deleted category is removed, not turned into "set uncategorised": since the first rule that sets a field wins (D-23), an action that sets `null` would silently stop later rules from setting the category. A rule left without actions is kept and shown as having none, so the user can fix or delete it (D-76).

### Deleting a group

As in Actual Budget (D-77): an empty group is deleted directly. A group with categories is deleted as one deletion of all its categories, following the steps above, with one target category (or none) for all of them and one preview that adds up their counts. The target is outside the group being deleted. The target of an empty group is checked by the same rules, though nothing would move: one path for every group. The answer gives the counts of each category and their sum. The confirmation gives each category's counts as read under the lock, and as total what the deletion did, as for a category: it can be lower than the sum, never higher, if another write took a row away from one of the categories meanwhile.

### Concurrent writes

The confirmation of a deletion first takes the **category lock**: in its database transaction it locks the rows of the categories it deletes (and of the group, for a group) in `FOR UPDATE`, and the target's row in `FOR KEY SHARE`, which is enough to stop the target from being deleted (D-141). Every write that points to a category already reads the category's row through its foreign key, which conflicts with `FOR UPDATE`, so a transaction, payee default, rule action or template mapping written on the category while it is being deleted is handled in one of two ways:

- written before the lock, or still running when the lock is asked: the deletion waits for it, then sees it and moves it with the rest;
- written after the lock: it waits for the deletion to finish, then fails, since the category no longer exists. Turning a transaction into a side of a transfer, or linking two, names no category: the side that keeps its own keeps the one the deletion moved it to.

Creating or changing an import template with mappings keeps their categories before it locks the template, so that it queues with the deletion instead of deadlocking; when the deletion came first, it answers `422 UNKNOWN_CATEGORY` ([import § Concurrent writes](import.md#concurrent-writes), D-166).

Without the lock, a transaction written in between would make the whole deletion fail, and a rule action or template mapping written in between would be removed by the cascade instead of moved to the target.

The target only in `FOR KEY SHARE`: a transaction written on the target, or a change of its 50/30/20 classification, does not wait for the deletion. Renaming or moving the target does wait, because its name and group are part of a unique key, and so does deleting it.

The rows are locked in order of id, each in its own mode, so two deletions that take each other's category as target queue one behind the other instead of deadlocking: the second finds its target, or its category, gone and answers `422 UNKNOWN_DELETION_TARGET`, or `404`. The order rules out a deadlock only between deletions. Another write can still take the same rows in the other order, such as a move of the target into the group being deleted, which holds the target and then waits for the group; the database then breaks the cycle by aborting one of the two, which writes nothing and answers `503 CATEGORY_BUSY` with `Retry-After`, and the same request can be sent again. A group is locked before its categories, so a category moved into it meanwhile cannot be left out. The wait is bounded as for the account lock: a deletion that waits more than three seconds for any one lock, one of its own or one its writes meet, writes nothing and answers `503 CATEGORY_BUSY` with `Retry-After`, and the same request can be sent again (D-139, D-140).

The previews of a deletion, and the reads that check a change of a category, take no lock. They read the category, then look for the group that holds it at that moment, not for the group it had at the first read: a category moved meanwhile is found in its new group, on the same side, and one deleted meanwhile answers `404 CATEGORY_NOT_FOUND`, or `422 UNKNOWN_DELETION_TARGET` if it is the target of the preview.

## Invariants

- A transaction's category is a category or `null`, never a group (CAT-1, CAT-3).
- Categories have exactly two levels (CAT-2).
- Group names are unique per user, ignoring case and surrounding spaces (CAT-9).
- Deleting a category never leaves a transaction, payee, rule or template mapping pointing to it (CAT-5, CAT-6, CAT-15).
- Nothing changes before the user confirms the deletion preview (CAT-4).
- A category deletion never touches another user's data (CAT-7).
- Category names are unique per group, ignoring case (CAT-12).
- Income and spending never mix: no move and no deletion carries a category's contents across the line (CAT-13).
- A deletion without a target never leaves a rule setting "uncategorised" (CAT-6).

## Edge cases

- **A category with nothing pointing to it:** the preview shows all counts at zero; confirming deletes it.
- **A crossing transfer in the deleted category** moves like any transaction; with no target it becomes an uncategorised transfer that still crosses the boundary.
- **Budget amounts of the target** are not changed by the deletion: the deleted category's amounts are dropped, never added to the target's (D-29).
- **A renamed bootstrap category** keeps its `systemKey` (CAT-8).
- **A rename that changes only the case** ("Home" to "home"), or a move to the group the category is already in, succeeds: the name does not collide with the row itself.
- **The target of a deletion is a group**, or the group being deleted: a group is not a category (D-27), so it answers as a target that does not exist.
- **A deletion that waits too long** for another write answers `503 CATEGORY_BUSY` and writes nothing ([Concurrent writes](#concurrent-writes)).
- **A rule whose only action set the deleted category** stays, with no actions, and is shown as such (CAT-6).
- **The last income group deleted:** allowed; until a new one exists, income for the budget's percentages and the analytics comes only from uncategorised positive amounts (D-74, D-97).

## Divergences from Actual Budget

1. **Budget amounts are deleted, not carried over.** When a category is deleted, Actual Budget moves its budget amounts to the target category along with its transactions; here they are deleted, with a warning in the preview, because adding them to the target's own plan may not be wanted (D-29).
2. **Payee defaults and rule actions move too.** Actual Budget asks for a target only for the transactions and the budget; here everything that points to the category follows the same target, template mappings included, so no rule, payee or mapping is left pointing nowhere (D-29, D-95).
3. **A deletion preview with counts** before anything changes (D-29).
4. **Several income groups, none protected.** Actual Budget has exactly one income group, which cannot be deleted; here any group can be an income group, and any can be deleted (D-28, D-74).
5. **Groups and categories are listed by name.** Actual Budget lets the user reorder them by hand; here they are ordered by name, ignoring case. Manual ordering would need a position field in the schema; it is left for later.

## API

The routes of the core, under `/api/v1`; Swagger (`/docs`) has every schema. Errors use the format of the exception filter, with the code in `error`; a request that is not valid is a `400` whose message starts with the path of the field, or has no path when the id in the URL, the body as a whole or its JSON is wrong.

| Route | What | Errors |
| --- | --- | --- |
| `POST /category-groups` | `{ name, isIncome }`: a group with no categories, on its side for good | `409 CATEGORY_GROUP_NAME_TAKEN` |
| `GET /category-groups` | The tree: every group of the user with its categories, both by name | — |
| `PATCH /category-groups/:id` | `{ name }`: renames the group; `isIncome` is refused with a `400` (D-142) | `404 CATEGORY_GROUP_NOT_FOUND`, `409 CATEGORY_GROUP_NAME_TAKEN` |
| `POST /category-groups/:id/deletion/preview` | `{ targetCategoryId }`, `null` for none: the counts of each category of the group and their sum, and the warnings; writes nothing | `404`, `422 UNKNOWN_DELETION_TARGET`, `422 DELETION_TARGET_IN_GROUP`, `422 INCOME_SPENDING_MISMATCH` |
| `POST /category-groups/:id/deletion` | `{ targetCategoryId }`: deletes the group and its categories; answers what it did | as the preview, and `503 CATEGORY_BUSY` |
| `POST /categories` | `{ groupId, name, expenseType? }`: a category in a group of the user | `409 CATEGORY_NAME_TAKEN`, `422 UNKNOWN_GROUP`, `422 EXPENSE_TYPE_ON_INCOME` |
| `PATCH /categories/:id` | `{ name?, groupId?, expenseType? }`: renames, moves to a group of the same side, sets or (with `null`) clears the classification | `404 CATEGORY_NOT_FOUND`, `409 CATEGORY_NAME_TAKEN`, `422 UNKNOWN_GROUP`, `422 INCOME_SPENDING_MISMATCH`, `422 EXPENSE_TYPE_ON_INCOME`, `503 CATEGORY_BUSY` (a move aborted in a deadlock with a group deletion) |
| `POST /categories/:id/deletion/preview` | `{ targetCategoryId }`, `null` for none: the counts and the warnings; writes nothing | `404`, `422 UNKNOWN_DELETION_TARGET`, `422 DELETION_TARGET_IS_SELF`, `422 INCOME_SPENDING_MISMATCH` |
| `POST /categories/:id/deletion` | `{ targetCategoryId }`: deletes the category; answers what it did | as the preview, and `503 CATEGORY_BUSY` |

The table leaves out `409 DB_FOREIGN_KEY`, the answer when a row named in the body is deleted by another request between the check and the write (D-143); Swagger lists it on the routes concerned.

`targetCategoryId` is required, so a deletion with no target is written `null` on purpose. The counts are `transactions`, `monthlyBudgets`, `payees`, `ruleActions` and `templateMappings`; `warnings` lists what the deletion drops rather than moves: `MONTHLY_BUDGETS_DELETED`, and with no target `RULE_ACTIONS_REMOVED` and `TEMPLATE_MAPPINGS_REMOVED` (CAT-4). A group or category of another user answers `404` on every route, as one that does not exist (D-48); as `groupId` or `targetCategoryId` in a body, it answers the `422` of an id that does not exist, `UNKNOWN_GROUP` or `UNKNOWN_DELETION_TARGET` (D-143). The statuses follow the convention of [architecture § Backend core modules](../architecture/overview.md#backend-core-modules) (D-140).

## Examples

### CAT-1 · A transaction can only be on a category

- **Given** group "Home" containing category "Utilities"
- **When** a transaction of −60.00 is assigned to "Home › Utilities"
- **Then** it is saved with that category
- **When** a transaction of −40.00 is assigned to the group "Home"
- **Then** it is rejected

### CAT-2 · No third level

- **Given** category "Home › Utilities"
- **When** the user tries to create a category inside "Utilities"
- **Then** it is rejected: a category belongs to a group and contains nothing

### CAT-3 · Uncategorised is the absence of a category

- **Given** no category called "Uncategorized" exists
- **When** a transaction of −25.00 is saved without a category
- **Then** its category is `null`
- **And** it appears in the uncategorised view

### CAT-4 · Deletion preview

- **Given** category "Restaurants" with 230 transactions, monthly budgets for 12 months, 8 payees whose default is "Restaurants" and 3 rules that set "Restaurants"
- **When** the user asks to delete "Restaurants" with target "Expenses"
- **Then** the preview shows 230 transactions, 12 monthly budgets, 8 payees and 3 rules
- **And** warns that the 12 monthly budgets will be deleted
- **And** nothing has changed

### CAT-5 · Deletion with a target

- **Given** the situation of CAT-4
- **When** the user confirms the deletion with target "Expenses"
- **Then** the 230 transactions have category "Expenses"
- **And** the 8 payees have default category "Expenses"
- **And** the 3 rules set "Expenses"
- **And** the 12 monthly budgets of "Restaurants" are deleted and the monthly budgets of "Expenses" are unchanged
- **And** "Restaurants" no longer exists

### CAT-6 · Deletion without a target

- **Given** the situation of CAT-4
- **When** the user confirms the deletion with no target
- **Then** the 230 transactions are uncategorised
- **And** the 8 payees have no default category
- **And** the 3 rules no longer have a "set category" action; a rule that had only that action is kept and shown as having no actions
- **And** no rule sets "uncategorised"
- **And** the 12 monthly budgets are deleted

### CAT-7 · Deletion is scoped to the user

- **Given** users A and B each have a category "Restaurants" with transactions
- **When** user A deletes "Restaurants" with no target
- **Then** user B's "Restaurants" and its transactions are unchanged

### CAT-8 · A bootstrap category can be renamed and deleted

- **Given** the bootstrap category "Groceries" with `systemKey` `GROCERIES`
- **When** the user renames it "Food shopping"
- **Then** it keeps the `systemKey` `GROCERIES`
- **When** the user deletes it
- **Then** it is deleted like any other category

### CAT-9 · Duplicate group names

- **Given** user A has group "Home"
- **When** user A creates another group "Home"
- **Then** it is rejected
- **When** user A creates a group "home " (lowercase, with a trailing space)
- **Then** it is rejected too

### CAT-10 · Moving a category to another group

- **Given** category "Home › Internet" with 12 transactions and a budget for November 2026
- **When** the user moves it to group "Bills"
- **Then** it is "Bills › Internet" with the same 12 transactions and the same November budget

### CAT-11 · Deleting a group with categories

- **Given** group "Car" containing "Fuel" (40 transactions) and "Insurance" (2 transactions)
- **When** the user deletes "Car" with target "Expenses"
- **Then** the preview shows 42 transactions, and the counts of budgets, payees and rules of both categories
- **When** the user confirms
- **Then** the 42 transactions have category "Expenses", "Fuel", "Insurance" and "Car" no longer exist

### CAT-12 · Category names are unique per group

- **Given** groups "Home" and "Car", and category "Home › Other"
- **When** the user creates "Car › Other"
- **Then** it is created
- **When** the user creates "Home › other"
- **Then** it is rejected, because "Home" already has "Other"

### CAT-13 · Income and spending do not mix

- **Given** income group "Income" with category "Salary", and spending group "Home" with category "Rent"
- **When** the user moves "Salary" to "Home"
- **Then** it is rejected
- **When** the user deletes "Salary" with target "Home › Rent"
- **Then** it is rejected, because the target is a spending category

### CAT-14 · Income is read from income groups, not from the sign

- **Given** income group "Income" with categories "Salary" and "Other income", and spending group "Spending" with category "Shopping"
- **When** in November 2026 the user records +2,000.00 on "Salary", +100.00 on "Other income", −30.00 and a refund of +30.00 on "Shopping"
- **Then** November's income is 2,100.00
- **And** November's spending on "Shopping" is 0.00

### CAT-15 · Template mappings follow a deletion

- **Given** template "Fineco account", which maps the bank category "Ristoranti" to "Restaurants" and "Bar" to "Restaurants"
- **When** the user asks to delete "Restaurants" with target "Eating out"
- **Then** the preview counts 2 template mappings
- **When** the user confirms
- **Then** "Ristoranti" and "Bar" map to "Eating out"
- **When** the user deletes "Eating out" with no target
- **Then** "Fineco account" no longer maps "Ristoranti" and "Bar", and their rows are uncategorised unless a rule or a payee default sets a category
