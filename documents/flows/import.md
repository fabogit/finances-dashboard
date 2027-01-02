# Import

How a bank file becomes transactions: the user uploads an xlsx or csv file for one account, a template maps its columns, every row is validated, given a payee and a category, checked for duplicates and for transfers, and shown in a preview. Nothing is saved until the user confirms, and the server checks everything again on confirm. Models and fields are defined in the [data model](../domain/data-model.md); payees and rules in the [rules and payees flow](rules-payees.md).

**Decisions:** D-05 (dynamic mapper for xlsx and csv), D-06 (stateless preview, re-validated on confirm, [ADR-0004](../adr/0004-stateless-import-staging.md)), D-13 (category sources in order: rules, payee default, bank category mapping), D-14 (parsing, mapping, rules, deduplication and preview in the core, [ADR-0005](../adr/0005-python-science-service-rest.md)), D-15 and D-43 (named templates, a default template per account, account chosen at upload), D-16 (layered deduplication, nothing dropped silently, [ADR-0007](../adr/0007-layered-deduplication.md)), D-22 (payee from a column or from cleanup and rules; proposals, never silent), D-23 (rules applied in every preview), D-24 (transfer suggestions confirmed by the user), D-30 (calendar date and optional time), D-48 (every query scoped to the user), D-59 (amounts in cents), D-65 (no transaction before the starting balance), D-79 (names ignore case), D-83 (template proposal by exact header), D-84 (notes column), D-85 (rows not booked yet), D-86 (composition of the exact hash), D-87 (choices on duplicates), D-88 (window of the approximate match), D-89 (fields of a merge), D-90 (confirm with differences), D-95 (category mappings as rows with a foreign key), D-96 (no category on an off-budget account), D-127 (deleting a template clears it from its accounts), D-158 (the wordings of the bank are in the template), D-165 (the shape of the columns, the saved header, the value that means booked), D-166 (a template is written whole, with its mappings; its place in the order of the locks), D-167 (the formats of the dates), D-168 (the library that reads an xlsx), D-169 (what of a file is read, and its limits), D-170 (how a value is read), D-172 (the preview: its limits, which template reads the file, the order of payee and rules).

## Behaviour

### Uploading a file

The user uploads one file for one account, chosen at upload: the account is never deduced from the file or from a category (D-15). A closed account is refused at once, since none of the rows could be saved (D-115). The file is xlsx or csv (D-05).

Its size is limited by `UPLOAD_MAX_BYTES`, 5 MiB by default ([setup § Environment files](../development/setup.md#environment-files), D-160): a larger file is refused, before reading it when its declared size is over the limit by more than 64 KiB. The rows and the text of an import have a limit too, which follows that one ([Limits](#limits)).

Nothing of the file is kept. To change the template, or to map the columns by hand, the client sends the same file again (ADR-0004). Files are read one at a time: while the core reads one it does nothing else, for about a quarter of a second with an ordinary file of 1,500 rows (D-172).

The template that reads it is, in order (D-15, D-43):

1. the template the user chose for this upload;
2. otherwise, the account's default template (`Account.defaultImportTemplateId`);
3. otherwise, a template proposed by the system;
4. otherwise, none: the preview has no rows, and the user chooses a template or maps the columns by hand.

**A default template that cannot read the file gives way to the next step** (D-172): the bank changed its columns, or the file is of another account. The preview says why the default was left out. This is for what another template could read: a column missing, repeated or out of range, no delimiter and, in a csv, a quote never closed or too many cells, which a wrong delimiter can cause. A file that no template can read is an error, and so is one that the template chosen by the user, or the mapping made by hand, cannot read.

The system's proposal (step 3) compares the file's header row with the header saved on each of the user's templates (`ImportTemplate.header`) and proposes the template whose header matches exactly. The two are compared cell by cell, not as one text, so the delimiter does not count and the same header matches in a csv and in an xlsx; the spaces around a cell and the empty cells at the end of the row do not count either, the case does (D-165). A template with no saved header, such as one for a file without a header row, is never proposed. The header of a csv is looked for with the delimiter of each template, so one without a delimiter is not proposed for it. The preview says the template was proposed; the user can keep it or pick another. **When more than one template has the header of the file, none is applied** (D-172): the preview lists them and the user chooses, because two templates with the same header can read the sign in opposite ways. There is no approximate comparison of headers in the MVP (D-83, IMP-16).

**Mapping the columns by hand.** When no template is applied, the preview has the first 50 rows of the file. A csv has them once for each delimiter that gives at least two columns, and the user sees which table is right: the delimiter is never guessed (D-169). The mapping has the fields of a template without its name, with the same checks; it goes with the file, and nothing of it is saved. To keep it, the client creates a template with it, and with the header row that the preview found. The preview gives no header when a template could not save it, over 100 columns or with a name over 100 characters: such a template is never proposed.

### Import templates

A template is a named mapping of one bank's file, reusable across accounts (D-15, D-43). It records:

- which column holds each field, and whether the file has a header row (`ImportTemplate.columns`, [below](#the-columns));
- the cells of that header row, for the proposal ([Uploading a file](#uploading-a-file)), and the csv delimiter;
- how dates and amounts are written (`ImportTemplate.dateFormat`, [below](#the-dates); `ImportTemplate.decimalSeparator`), and the sign convention (`ImportTemplate.signConvention`): a signed amount, a signed amount to flip, or separate in and out columns, where the sign of the out column is ignored, since some banks write it negative;
- the value of the booking status column that means booked (`ImportTemplate.bookedValue`, [Reading and validating the rows](#reading-and-validating-the-rows));
- the wordings that the bank writes around the name of who was paid, in two lists, empty at first (`ImportTemplate.payeePrefixes`, `ImportTemplate.genericTexts`, D-158, [rules and payees flow](rules-payees.md#imported-payee));
- the mapping from the bank's category values to the user's categories (`ImportTemplateCategoryMapping`), such as "Spesa supermercato" → "Food › Groceries". Each mapping is a row with a foreign key to the category, so deleting a category moves or removes it ([categories flow](categories.md#deleting-a-category), D-95);
- the window of the approximate match (`ImportTemplate.matchWindowDays`, [Duplicates](#duplicates)).

Template names follow the rule for names the user sees: unique per user, ignoring case and surrounding spaces (D-79). Deleting a template sets the default template of the accounts that used it to `null` and deletes its mappings, in one database transaction (D-127, IMP-26); nothing else of the accounts changes.

#### The columns

`ImportTemplate.columns` has one of two shapes (D-165):

```json
{ "hasHeader": true, "fields": { "date": "Date", "description": "Description", "amount": "Amount" }, "filter": { "column": "Product", "value": "Current" } }
{ "hasHeader": false, "fields": { "date": 1, "description": 3, "amount": 4 } }
```

- **With a header row**, each field names its column by the text of the header, so a column that the bank adds does not shift the others. The header row has no number: a bank can write more or fewer lines above it from one export to the next, so it is looked for ([Reading a file](#reading-a-file)), and the data start on the next row.
- **Without one**, each field gives the position of its column, from 1, and `ImportTemplate.startRow` is the first row of data, from 1 to 50.

| Field | Required | |
| --- | --- | --- |
| `date`, `description` | yes | |
| `amount` | with `SIGNED` and `SIGNED_FLIPPED` | |
| `in`, `out` | with `IN_OUT` | |
| `time` | no | Can name the column of `date`, when the bank writes both in one. |
| `fee` | no | A fee that the bank writes in its own column: the balance moves by the amount minus the fee. |
| `currency` | no | So that a row in another currency is not read as euro (D-07). |
| `payee`, `notes`, `bankCategory`, `bankId`, `bookingStatus` | no | |

`filter`, optional, keeps only the rows with a value in a column, ignoring case: one file can hold two accounts, told apart by a column, and each account then has its own template.

The notes column is optional, as in Actual Budget: it fills `Transaction.notes`. A rule that sets the notes replaces those of the file, as in Actual Budget and as on existing transactions; the preview still has the bank's among the original values (D-23, D-78, D-84, D-172, IMP-17).

**A template that cannot work is refused when it is saved** (IMP-25), with a `400` that names the field:

- a required field with no column, or a field that the sign convention does not use;
- one column used for two fields, apart from the date and the time;
- a `startRow` with a header row, or none without it; a header saved for a file that has none;
- a `bookedValue` without a booking status column, or the column without the value;
- the time in the column of the date and a `dateFormat` without it, or the time in its own column and a `dateFormat` that has it too;
- a column that the saved header does not have, or has twice.

A change is checked on the template it would leave: one that is valid on its own but does not fit what is saved, such as a new sign convention without its columns, is a `422 IMPORT_TEMPLATE_INCONSISTENT` that names the field.

#### The dates

`ImportTemplate.dateFormat` is the exact format of the column (D-167): `DD`, `MM` and `YYYY` in any order, each always with all its digits, separated by `/`, `-`, `.`, a space or nothing; then, when the column has the time too, a space or a `T` and `HH:mm` or `HH:mm:ss`. `DD/MM/YYYY`, `YYYYMMDD` and `YYYY-MM-DD HH:mm:ss` are formats; `D/M/YY` and `DD MMM YYYY` are not, and a template with one is refused when it is saved. A year of two digits does not say its century. How a time in a column of its own is written is not in the template: `HH:mm` and `HH:mm:ss` are read ([The values of a row](#the-values-of-a-row)). A date cell of an xlsx says its own day, so the format does not count for it.

### Reading a file

What a file is comes from its content, never from its name (D-169): an xlsx, or else a csv in UTF-8. What cannot be read whole is refused, with one of the [errors of a file](#errors), and no row of it is shown.

- **An xlsx.** Its first sheet is read, in the order of the tabs, even if it is hidden; when another sheet has data too, the result says so. The size that a sheet declares does not count: every row it has is read. A formula is worth its saved result. Merged cells have their value in the first one only, and the others are empty: copying it would be a guess. Hidden and filtered rows are read, because they are in the file.
- **A csv** is in UTF-8, with or without a BOM; any other encoding is refused, because a wrong guess changes the letters without failing. Its delimiter is the one of the template. A quote inside a cell that does not start with one is text (`BAR "DA GINO"`).
- **Every text** loses the spaces around it and takes the composed form of Unicode (NFC), and its line breaks are all `\n`: a csv has `\r\n` where an xlsx has `\n`, and the same row must have the same hash. Its case and the spaces inside it stay.
- **The header row** is the first of the first 50 rows that has every column the template names, its filter included; the case counts. When there is none, the error names the fields whose columns are missing from the row that has the most of them. A name of the template that is in the row twice is an error; other columns, repeated or added by the bank, do not count. The proposal by exact header (D-83) looks in the same 50 rows.
- **Without a header row** the columns are positions. A csv that is narrower than one of them is refused; an xlsx can leave out the empty cells at the end of a row, so there the cell is empty.

#### Limits

The reader stops at a limit and refuses the file: it never shows a part of the rows, and never cuts a text (D-169). A file also has the limit on its size (D-160).

| Limit | Value | Why |
| --- | --- | --- |
| Content of an xlsx once decompressed, all its parts together | 10 MiB | 5,000 rows of 20 columns with a text of 300 characters in each row have 7. A file of a few kB can hide hundreds of MiB. |
| Characters of the texts of an xlsx, in all its cells | 10,485,760 | An xlsx writes once a text that many cells have: 4 kB can be 16 billion characters. |
| Rows of the file, the empty ones included | 10,000 | Years of a statement. |
| Cells of a sheet, those skipped before the last one of a row included | 250,000 | 10,000 rows of 25 columns. |
| Description, payee | 1,000 characters | The texts of banks have a few hundred. |
| Notes | 500 | The most that the notes of a transaction have. |
| Category, booking status and ID of the bank | 100 | The longest text that a template can compare. |

A text over its limit is an error of its row, and only if the template reads its column.

**An import has two limits more, which follow `UPLOAD_MAX_BYTES`** (D-172), so that what passes here fits in the confirmation, which sends every row back:

| Limit | For each MiB | With 5 MiB, the default | At most |
| --- | --- | --- | --- |
| Rows shown, good or with an error; not the empty ones, nor those left out by the filter | 300 | 1,500 | 10,000 |
| Original values of all the rows, as JSON | 30% of it | 1.5 MiB | 10 MiB |

Both stop growing at 10,000 rows, the most that the reader takes, which is a provisional ceiling: #193 confirms it, or lowers it, once it has measured the writing. The size of the file cannot say how many rows it has: the same rows take three or four times less in an xlsx than in a csv. A longer file is refused with the number in force, and the user splits it. With the default, the answer for 1,500 rows with long texts has 2.6 MiB; no file can make it longer than about 13 MiB.

### Reading and validating the rows

Each row is read with the template and turned into a candidate transaction: calendar date, optional local time (D-30), amount in cents (D-59), description, and the optional bank ID, bank category and payee text. A row that cannot be read is an **error row**: it has the reason, as a code and the field to correct ([errors of a row](#errors)), its original values ("31/02/2026", "12,3,4") and the fields that were read. A field that was not has no value: it is never read as 0, as an empty date or as today, and the row cannot be confirmed until the user fixes it or discards it. Every problem of a row is given at once.

Each row has the number that the user sees when opening the file: the row of Excel, or the line of the csv where it starts. The rows after the header row are counted once each: read, empty, or left out by the filter of the template. An empty row is counted wherever it is, except at the end of an xlsx, where it is only formatting.

The cells of a row, as text, are there only to show it. They are never read again with the template: a date of Excel is `2026-12-01` there whatever the format, and the sign of the money out depends on the whole file. **The original values that the confirm sends back, and that the [exact hash](#the-exact-hash) is made of, are those of the candidate.** The cells shown of a row are at most 100, and the long ones are cut when they are over 1,000 characters in all: a file within the limits of the reader can have millions of characters in columns that no template reads (D-172).

#### The values of a row

A row is read in this order: is it empty, are its cells in their place, does the filter keep it, its fields. So the errors of another account in the same file are not shown, and a row whose cells are out of place is never left out for what it does not say. Then (D-170):

- **Date.** A text has exactly the format of the template, and a day that exists. A date cell of an xlsx has its own, counted from 1900 or from 1904 as the file says. Never through the time zone of the server (DM-1).
- **Time**, from the column of the date or from its own, where an empty cell is no time. It always has the seconds, `10:30:00`, so that a csv and an xlsx of the same row give the same hash. A date and time of Excel are rounded to the second together: 23:59:59.6 is midnight of the next day.
- **Amount.** Exact cents. A sign in front, `-`, `+` or `−`; the decimals after the separator of the template; the thousands, if they are there, in groups of three with one separator, a dot or a comma (the one that is not for the decimals), a space or an apostrophe. `1.234,56` is 1234.56 with the comma; `12.50` is an error with it, and so are a currency symbol, a sign at the end and `12,`. **More than two decimals are an error**, unless the others are zeros: `12,3400` is 12.34, `12,345` is not rounded.
- **Two columns.** Money in is positive, money out is out whatever its sign, and an empty cell is 0. Two amounts other than 0, or none, are an error, and so is money in that is negative. When the out column has both signs, the rows with the less frequent one, or all if they are as many, are errors to check: one may be a reversal.
- **Fee.** The amount of the candidate is the amount less the fee, so that the candidates add up to the change of the balance. A negative fee is an error to check: it would be added.
- **Currency.** Anything but EUR, ignoring case, is an error, and so is an empty cell (D-07).
- **Description.** Required: an empty one is an error, so that a file whose texts were lost is noticed.
- **A text that is a number.** A description, an ID or another text that an xlsx keeps as a number of more than 15 digits is an error: Excel has already lost its end, and two transactions would have the same. When the column is optional, as that of the ID, the user can leave it out of the template.

#### Errors

No message has a text of the file or of the template, because the lines above the header row have the name and the account number of the user: it names the fields.

| Of the file | When |
| --- | --- |
| `EMPTY_FILE` | No byte, or only a BOM. |
| `NOT_XLSX_NOR_UTF8` | A PDF, an image, a csv in another encoding. |
| `OLD_OR_PROTECTED_EXCEL` | An .xls, or an xlsx with a password. |
| `UNREADABLE_XLSX` | Damaged, cut short, or a zip that is not a workbook; or not in UTF-8, or with what could be read in two ways and no program is known to write, as a number that is a space, a cell out of its place, or a text that names a shared one that is not there. Opening the file with a spreadsheet and saving it again as xlsx usually makes it readable. |
| `FILE_TOO_LARGE_INSIDE`, `TOO_MANY_ROWS`, `TOO_MANY_CELLS` | Over a [limit](#limits). |
| `QUOTE_NOT_CLOSED` | A quote of a csv never closed, with its line: which rows follow is not known. |
| `DELIMITER_MISSING` | A csv read with a template that has no delimiter. |
| `COLUMNS_NOT_FOUND`, `COLUMN_REPEATED` | No header row, or a name of the template twice in it, with the fields. |
| `COLUMN_OUT_OF_RANGE` | A csv without a header row and without one of the positions, with the fields. |
| `TOO_MUCH_TEXT` | The original values of the rows are over their [limit](#limits). |
| `RULES_TOO_SLOW` | The rules have run for 30 seconds on the rows and have not finished ([below](#payee-and-category-of-each-row)). |

| Of a row | When |
| --- | --- |
| `CELL_COUNT` | A row of a csv with more or fewer cells than the header row, or than the first row of data without one. |
| `QUOTE_MISPLACED` | A text after a closed quote in a csv: `"BAR "GINO""`. |
| `CELL_UNREADABLE` | A formula with no saved result, an error of Excel, a character that a text cannot have, more than 30 accents on one letter, a number that lost its end. |
| `VALUE_MISSING` | An empty date, description, amount or currency. |
| `DATE_INVALID`, `TIME_INVALID` | Another format, or a day or a time that does not exist. |
| `AMOUNT_NOT_A_NUMBER`, `AMOUNT_TOO_PRECISE`, `AMOUNT_OUT_OF_RANGE` | `12,3,4`; more than two decimals; more than the database holds (D-59). |
| `IN_AND_OUT`, `NO_IN_NOR_OUT`, `IN_NEGATIVE`, `OUT_SIGN_UNUSUAL` | Money in and out, as above. |
| `FEE_NEGATIVE`, `CURRENCY_NOT_EUR`, `TEXT_TOO_LONG` | As above. |

#### What the user checks

A row dated before the account's starting balance is flagged and cannot be confirmed as it is ([balances flow](balances.md#opening-an-account), D-65): the user discards it, or first moves the starting balance back.

Some banks list payments they have not booked yet, in a column that gives the booking status of each row. Their date and description can change when the bank books them, so importing them now would give a duplicate later, and a reconciliation against the bank's balance would see a difference that is not there (D-67). A template can map that column and name the value that means booked (`ImportTemplate.bookedValue`), compared ignoring case. A row with any other value is shown in the preview, deselected, with the label "not booked yet"; the user can still select it (D-85, IMP-18). The template names the booked value and not the other one, so a value never seen before is shown to the user instead of being imported as booked (D-165).

### Payee and category of each row

For every valid row, in this order:

1. **Imported payee.** The template's payee column if it has one; otherwise the description after deterministic cleanup. The result is stored in `Transaction.importedPayee` ([rules and payees flow](rules-payees.md#imported-payee)).
2. **Payee with that name**, ignoring case (D-79).
3. **Rules.** The user's rules run on the row, in order; for each field the first rule that sets it wins (D-23). They see the payee of step 2 and can replace it, so a condition on the payee holds on a payee found by name too (D-172). They can set the payee, the category, the notes, or mark the row as a transfer. With neither a rule nor a payee with that name, the preview proposes a new payee, named as the bank writes it; it is created only if the user accepts (D-22). No payee is proposed from a generic wording of the template, nor from a text over 100 characters, the most of a payee's name: that is half a description, and a name cut from it would mean nothing.
4. **Category**, from the first source that gives one (D-13):
   1. a rule;
   2. the payee's default category (`Payee.defaultCategoryId`);
   3. the template's mapping of the bank's category value;
   4. none: the row is uncategorised.

   On an off-budget account no row gets a category, from any source: its transactions stay out of income and spending (D-96, [analytics](analytics.md#what-counts)).

   The category suggested by the computation service is post-MVP. The preview shows the source of each row's category: the rule, the payee default, the bank mapping, or none (D-13). It also lists the values of the bank that the template does not map, with their rows: a bank can rename one.

A row with an error gets none of these, because the rules read the date and the amount, which it may not have.

The other requests are answered while the rules run, which takes 30 seconds at most (D-172): 300 regular expressions on 1,500 rows with the longest texts take about 6, so only expressions written to be slow come to that, or as many rules on a far longer file. The answer is then an error, and not rows left without their rules: half a file categorised would look whole.

When the user changes the category of a row that has a payee, the client proposes saving that category as the payee's default, or creating a rule; nothing is saved without the user's answer (D-22). The server gives what the proposal needs, the payee and the category of the row with their sources, and not the proposal, which depends on what the user is editing (D-172).

### Duplicates

Every valid row is checked against the account's existing transactions, in layers, from certainty to suggestion (D-16, [ADR-0007](../adr/0007-layered-deduplication.md)):

1. **Bank ID.** A row whose bank ID already exists on the account (`Transaction.bankId`) is already imported.
2. **Exact hash.** A row whose hash already exists on the account (`Transaction.importHash`) is already imported: the same file, or an overlapping one, imported again.
3. **Approximate match.** A row with the same amount as an existing transaction of the same account, dated within the window, is a *possible duplicate*: a transaction entered by hand, or the generated side of a transfer ([transfers flow](transfers.md#when-the-other-side-is-imported-later)).

Uniqueness is per account, never global: the same row on another account or for another user is not a duplicate (D-16). Every duplicate is shown in the preview with its layer and the transaction it matches; nothing is discarded silently (D-16).

#### The exact hash

The hash (`Transaction.importHash`) is a SHA-256 of (D-86):

- the date;
- the time, `HH:mm:ss`, when the template maps one;
- the amount in cents;
- the description, as read: without the spaces around it and in NFC;
- the row's **occurrence number** among the identical rows of the same file: the first of two rows "BAR CENTRALE", −1.20, on the same day is 1, the second is 2.

It is computed on the row as read, before the user or a rule changes anything, so the same row always gives the same hash. The occurrence number keeps two legitimate identical rows apart, and it survives an overlapping file: in a file with October and November, the two coffees of October are still the first and the second of their kind, so both are recognised (IMP-9). The row's position in the file would not: it changes from one file to the next.

#### What the user can do

- **Already imported** (bank ID or exact hash): the row is shown deselected, linked to the transaction it matches, so the user can check it. It cannot be imported again; the unique constraints would reject it (D-87, IMP-19).
- **Possible duplicate:** three choices, merge it with the transaction it matches (the default), import it as a new transaction, or discard it (D-87, IMP-20).

#### The window of the approximate match

The window is set on the template (`ImportTemplate.matchWindowDays`): from 1 to 90 days before and after the row's date, 7 by default, as in Actual Budget (D-88). A bank that books card payments late can have a wider one; most banks need 3 to 10 days. When several transactions match a row, as in Actual Budget, the one with the same payee comes first, then the nearest date, and each existing transaction matches at most one row.

Only transactions with no bank ID and no hash are candidates: those entered by hand and the generated sides of transfers, which are what the approximate match is for. A transaction that came from an import already has its own row in some file, so with a wide window a monthly payment of the same amount is not taken for a duplicate of last month's (D-88, IMP-21, IMP-22).

### Merging a row with an existing transaction

When the user merges a row with the transaction it matches, one transaction remains: the existing one, completed with the bank's data. A merged generated transfer side stays linked to its pair (D-24).

The fields of the merged transaction (D-89, IMP-23):

| Field | Value |
| --- | --- |
| payee, category, notes | the existing transaction's, when set; otherwise the row's, as in Actual Budget |
| `bankId`, `importHash`, `description`, `importedPayee` | the row's, so a later re-import recognises it |
| `date`, `time` | the row's |
| `amount` | the same on both, by definition of the match |

The date comes from the bank, unlike Actual Budget, which keeps the existing date: every imported transaction of the account then has the bank's date, and the account follows the bank's list when it is reconciled (D-67, D-68). A purchase entered on 31 October and booked by the bank on 2 November moves to November; the user can still change its date. For a side of a transfer, only that side changes; the other side keeps its own date (D-73).

### Transfer suggestions

The preview suggests that a row is one side of a transfer when (D-24):

- a rule marks it as a transfer to an account (D-23); or
- another of the user's accounts has a transaction with the opposite amount within the template's window (D-88), which is not already a transfer. Here imported transactions are candidates too: the other side of a transfer usually comes from another bank file.

A suggestion is never applied without the user's confirmation. When confirmed, the row is saved as a `TRANSFER`: either the counterpart is generated on the other account, or, when the counterpart already exists there, the two are linked ([transfers flow](transfers.md#creating-a-transfer)). A transfer to a closed account is not suggested.

### The preview

The upload returns, without writing anything (D-06):

- the file: its type, its header row, whether another sheet has data, and the first and the last date of its rows. A csv cut short by a failed download has nothing that says so, and the dates are how the user notices it;
- the template used and how it was chosen; the candidates when several have the same header; why the default was left out; the first rows when no template was applied;
- every row, with its cells, its original values, the payee, the category and the notes with their sources, and its status: new, error, before the starting balance, and, with #192 and #194, already imported, possible duplicate, suggested transfer. "Not booked yet" is a label and not a status, because such a row can also be before the starting balance. Only the new rows that are booked start selected;
- the proposals: the new payees, each once, with the number of its rows;
- the values of the bank's category that the template does not map;
- totals: the rows shown, those left out because they are empty or by the filter, those selected, those not booked yet, and the count of each status.

The user edits the rows, chooses for each duplicate and suggestion, accepts or declines proposals, and confirms. Closing the page loses the review (ADR-0004).

### Confirming

The client sends the rows the user wants to import, with every choice. The server trusts nothing it receives: it reads the account, the rules, the payees and the existing transactions again and recomputes every check (D-06). If everything still holds, it writes in one database transaction: the new transactions, the merges, the transfer counterparts and links, and the accepted payees, payee defaults and rules.

When the re-validation differs from what the user saw (another import added a duplicate meanwhile, a category in the rows was deleted, the account was closed), nothing is saved: the confirm answers 409 Conflict with a new preview of the same rows, and the user reviews the differences. Saving only the rows that still hold would import part of a file silently (D-90, IMP-24).

### Without the computation service

The import does not call the computation service in the MVP: parsing, mapping, rules, deduplication and the preview run in the core (D-14, [ADR-0005](../adr/0005-python-science-service-rest.md)). An import works the same whether the service is up or down. When the category suggestion of the service arrives (post-MVP), it will be the last category source, and an import with the service down will only lack that suggestion.

### Concurrent writes

The writes of the templates follow the order of the locks of the whole core (D-159), in which the templates come after the payees: **accounts, the user's list of rules, categories, payees, import templates, then the rows a write changes** (D-166).

- **Creating or changing a template with mappings** first keeps the categories that the mappings name, in `FOR KEY SHARE`, then locks the template in `FOR UPDATE`. A mapping written before the deletion of its category moves with the rest ([categories flow](categories.md#concurrent-writes), D-141); one written after it finds no category and answers `422 UNKNOWN_CATEGORY`. Two changes of one template run one after the other, and the second is checked on what the first left.
- **Deleting a template** locks the accounts that have it as default, clears it from them, then deletes it. An account that chooses it meanwhile makes the deletion start over, once, and clear that account too; if it happens again, the answer is `503`. An account that chooses it after the deletion answers `422 UNKNOWN_DEFAULT_IMPORT_TEMPLATE`.

A wait longer than three seconds, or a deadlock that the database breaks, writes nothing and answers `503 IMPORT_TEMPLATE_BUSY` with `Retry-After` (D-140); the same request can be sent again.

## Invariants

- Nothing is written before the user confirms, and a confirm writes everything or nothing (IMP-1, IMP-13).
- Every row of the file is accounted for in the preview: imported, skipped as empty, error, duplicate or discarded; nothing disappears silently (IMP-3, IMP-12).
- A row that cannot be read is never saved with a default value (IMP-3).
- A bank ID or an exact hash appears at most once per account (IMP-7, IMP-8).
- Every category in the preview shows its source (IMP-2).
- No payee, payee default or rule is created without the user's acceptance (IMP-2, RUL-4).
- The import works with the computation service down (IMP-11).
- An already imported row cannot be imported again (IMP-19).
- A transaction that came from an import is never a candidate for the approximate match (IMP-22).
- A saved template can work: no change leaves one whose parts do not agree (IMP-25).
- An account never points to a template that does not exist (IMP-26).

## Edge cases

- **A file for the wrong account:** the template matches but every row is new; nothing tells the account apart, so the user must check the preview. A starting balance after the rows' dates flags them all (IMP-14).
- **The same file imported twice:** every row is already imported (IMP-8).
- **Two identical rows in one file:** both are new (IMP-9).
- **An overlapping file** (October, then October and November): October's rows are already imported, November's are new (IMP-8).
- **A row that matches a generated transfer side:** a possible duplicate, merged by default ([TRF-4](transfers.md#trf-4--importing-the-other-side-later-merges-it-with-the-generated-one)).
- **A possible duplicate the user imports as new:** both transactions stay; the user takes responsibility for it.
- **An empty file** (0 bytes) is an error, `EMPTY_FILE`: it is nearly always a failed download. **A file with only a header,** or whose rows are all left out by the filter, gives a preview with no rows, and nothing to confirm.
- **Two spellings of a new payee** that differ only by case, "BAR CENTRALE" and "Bar Centrale", are one proposal, with the name of the first row (D-79).
- **A file that no delimiter divides in columns,** with no template applied: the preview has no rows to map, and the user checks the file. When the account has a default template, the answer is the error that kept it from reading the file, which says more.
- **A row not booked yet, imported anyway:** when the bank books it, its date or description may differ, so the booked row is usually a new row; with no bank ID, the approximate match does not see the first one either, since it came from an import. The label in the preview warns of this (IMP-18).
- **A wide window** (30 or 90 days) on an account with manual entries flags more possible duplicates; the user chooses for each one (D-88).
- **Two possible duplicates for one existing transaction:** only the first row in the order of preference matches it; the other is new (D-88).
- **Rows discarded in a preview come back on the next import:** the preview is stateless and nothing records a discarded row ([ADR-0004](../adr/0004-stateless-import-staging.md)), so importing the same file again shows them as new once more.
- **A template changed between two imports** (another column as the description, a time column added or removed): the [exact hash](#the-exact-hash) of every row changes, so a file already imported shows its rows as new again, apart from those matched by bank ID. The approximate match does not catch them either, because transactions that came from an import are not its candidates (D-88); the user discards them in the preview.

## Divergences from Actual Budget

1. **Templates are named and shared across accounts.** Actual Budget remembers the csv settings of each account; here a template has a name, can serve several accounts of the same bank, and an account has a default one (D-15, D-43).
2. **Layered deduplication.** Actual Budget matches by imported ID and then approximately; here the exact hash adds a certain layer for re-imports of files without IDs (D-16, [ADR-0007](../adr/0007-layered-deduplication.md)).
3. **Category sources in a fixed order, shown per row** (D-13).
4. **The server re-validates on confirm.** Actual Budget's preview and import run in the same local application; here the client is not trusted (D-06, [ADR-0004](../adr/0004-stateless-import-staging.md)).
5. **The window of the approximate match is set per template,** from 1 to 90 days; Actual Budget uses 7 days. Imported transactions are never candidates; Actual Budget leaves them out only when the row has a bank ID too (D-88).
6. **A merge takes the bank's date.** Actual Budget keeps the date of the existing transaction (D-89).
7. **Rows not booked yet are deselected** when the template maps the booking status (D-85).
8. **The header row is found by its names.** Actual Budget skips a fixed number of lines at the start and at the end of a csv (D-165).
9. **A column gives one field,** apart from the date and the time; in Actual Budget one column can fill several. Here a template also maps the time, a fee, the currency, the bank's ID and the booking status, and can filter the rows. Actual Budget can also read money in and out from a column that says it with a value, and multiply the amounts; a template cannot.
10. **The format of the dates is exact** (D-167). Actual Budget offers three orders of day, month and year, each with a year of four or of two digits, ignores the separators, and reads the English names of the months.
11. **The bank's categories are translated by a table** of the template (D-95). Actual Budget takes the category of a row only when it has the name of one of the user's.
12. **The delimiters of a csv** are the comma, the semicolon, the tab and the vertical bar; Actual Budget also has the tilde.
13. **An xlsx is read** (D-05). Actual Budget reads csv, tsv, qif, ofx, qfx and xml, and no xlsx.
14. **A csv is in UTF-8 or is refused.** Actual Budget also reads UTF-16 and the encodings that the user picks, and replaces the letters it cannot read (D-169).
15. **An amount is exact or is an error.** Actual Budget removes what is not a digit and guesses the separator of the decimals (D-170).
16. **A row of a csv has the cells of its header.** Actual Budget accepts more or fewer (D-169).
17. **Money in and money out in one row is an error.** Actual Budget keeps the money out (D-170).
18. **Empty rows and rows left out by the filter are counted.** Actual Budget skips the empty ones without saying it.
19. **A new payee is proposed, and keeps the name the bank writes** (D-22, D-172): "BAR CENTRALE". Actual Budget creates it during the import, and by default rewrites its name with capital initials. So while the rules run here, the row has no payee, and there it has the new one. Nor does Actual Budget limit its name; here it has at most 100 characters.
20. **An import has a maximum number of rows and of text,** and its rules a maximum time (D-172). Actual Budget, where the file stays on the machine of the user, has none.

## API

The routes of the import and of the templates, under `/api/v1`; Swagger (`/docs`) has every schema. Errors use the format of the exception filter, with the code in `error`; a request that is not valid is a `400` whose message starts with the path of the field.

| Route | What | Errors |
| --- | --- | --- |
| `POST /imports/preview` | A form (`multipart/form-data`) with `file`, `accountId` and, optionally, `importTemplateId` or `mapping`, a JSON text with the fields of `POST /import-templates` without `name`; not both. Answers `200` with the [preview](#the-preview) and writes nothing | `409 ACCOUNT_CLOSED`, `411 UPLOAD_LENGTH_REQUIRED`, `413 UPLOAD_TOO_LARGE`, `422 UNKNOWN_ACCOUNT`, `422 UNKNOWN_IMPORT_TEMPLATE`, `422 UNKNOWN_CATEGORY`, and a `422` for each of the [errors of a file](#errors) |
| `GET /import-templates` | Every template of the user with its mappings, by name, with no pages: a few for each user | — |
| `POST /import-templates` | `{ name, columns, dateFormat, decimalSeparator, signConvention, header?, startRow?, delimiter?, bookedValue?, matchWindowDays?, payeePrefixes?, genericTexts?, categoryMappings? }`: a template | `409 IMPORT_TEMPLATE_NAME_TAKEN`, `422 UNKNOWN_CATEGORY`, `503 IMPORT_TEMPLATE_BUSY` |
| `PATCH /import-templates/:id` | The same fields, each optional: `columns` and each list that is sent replace the whole value, `null` clears `startRow`, `delimiter` or `bookedValue` | `404 IMPORT_TEMPLATE_NOT_FOUND`, `422 IMPORT_TEMPLATE_INCONSISTENT`, and as `POST` |
| `DELETE /import-templates/:id` | Deletes it with its mappings, and clears it from the accounts that have it as default; `204` | `404 IMPORT_TEMPLATE_NOT_FOUND`, `503 IMPORT_TEMPLATE_BUSY` |

The default template of an account is a field of [`PATCH /accounts/:id`](balances.md#api).

- **The mappings are part of the template** (D-166): `categoryMappings` is a list of `{ bankCategory, categoryId }`, saved with the rest, all or nothing. The bank's category is compared ignoring case, as the rules do, so two mappings that differ only by it are refused.
- **The header is sent by the client,** as the cells it read; the server removes the spaces around them and the empty cells at the end. Empty means that the template is never proposed.
- **Texts of the bank** (names of columns, `bookedValue`, the value of the filter, wordings, bank categories) are saved without the spaces around them and in the composed form of Unicode (NFC), so that an accent written in two ways is the same; the texts of a file are read in the same way ([Reading a file](#reading-a-file)).
- **Limits:** a name or a text of the bank is at most 100 characters and never empty; a file has at most 100 columns; each list of wordings has at most 50 entries and the mappings are at most 200, none twice ignoring case. A body over 100 kB answers `413`.

What belongs to another user answers `404` in the path, and the `422` of an id that does not exist in a body (D-48, D-143). No message holds a text of the user or of the bank.

## Examples

### IMP-1 · The preview writes nothing

- **Given** account "Checking" with 10 transactions
- **When** the user uploads a file of 20 rows for "Checking"
- **Then** the preview shows 20 rows
- **And** "Checking" still has 10 transactions

### IMP-2 · The source of the category

- **Given** a rule "imported payee contains ESSELUNGA → payee Esselunga"
- **And** payee "Esselunga" with default category "Food › Groceries"
- **And** the template maps the bank's category "Spesa supermercato" to "Food › Supermarket"
- **When** the row "PAGAMENTO POS ESSELUNGA MILANO 1234", −62.40, bank category "Spesa supermercato" is previewed
- **Then** its payee is "Esselunga", set by the rule
- **And** its category is "Food › Groceries", with the source "payee default", because the payee default comes before the bank mapping
- **When** the user changes its category to "Food › Supermarket"
- **Then** the client, which has the payee, the category and their sources from the preview, proposes to save "Food › Supermarket" as the default category of "Esselunga"
- **And** nothing is saved unless the user accepts

### IMP-3 · A row that cannot be read is an error

- **Given** a file with a row dated "31/02/2026" and a row with the amount "12,3,4"
- **When** the file is previewed
- **Then** both rows are errors, with the reason and the original values
- **And** neither has a date of today, an empty date or an amount of 0
- **And** the import cannot be confirmed while they are selected

### IMP-4 · Template order

- **Given** templates "Fineco account" and "Fineco card", and account "Card" with default template "Fineco card"
- **When** the user uploads a file for "Card" choosing "Fineco account"
- **Then** the file is read with "Fineco account"
- **When** the user uploads a file for "Card" choosing no template
- **Then** the file is read with "Fineco card"

### IMP-5 · A template serves two accounts

- **Given** template "Fineco card" and accounts "Card" and "Second card", both with default template "Fineco card"
- **When** the user uploads the monthly export of each card
- **Then** both are read with "Fineco card" and each row goes to the account chosen at upload

### IMP-6 · A manual entry is a possible duplicate

- **Given** a transaction "Fuel" of −50.00 on "Checking" dated 2026-10-03, entered by hand
- **When** on 2026-10-10 the "Checking" statement is previewed with the row "PAGAMENTO POS ENI 1234", −50.00, dated 2026-10-04
- **Then** the row is a possible duplicate of "Fuel"
- **When** the user confirms the merge
- **Then** "Checking" has one transaction of −50.00 for this payment, with the bank's description

### IMP-7 · Bank IDs

- **Given** a template that maps the bank's transaction ID, and a transaction on "Checking" with bank ID `TX-1`
- **When** a file for "Checking" with a row whose bank ID is `TX-1` is previewed
- **Then** the row is already imported
- **When** a file for "Card" with a row whose bank ID is `TX-1` is previewed
- **Then** the row is new

### IMP-8 · Re-importing the same file

- **Given** the October statement of "Checking", 120 rows, imported on 2026-11-02
- **When** the same file is previewed again
- **Then** all 120 rows are already imported, by exact hash
- **When** a file with October and November is previewed
- **Then** October's rows are already imported and November's are new

### IMP-9 · Two identical rows in one file

- **Given** a file with two rows "BAR CENTRALE", −1.20, dated 2026-10-03, with no time column
- **When** the file is previewed and confirmed
- **Then** both are imported as two transactions
- **When** the same file is previewed again
- **Then** both rows are already imported

### IMP-10 · A full preview

- **Given** account "Checking" and the October statement of 120 rows
- **And** 3 of them were entered by hand, 15 match no rule, payee default or bank mapping, 2 are transfers to "Deposit" with their other sides already on "Deposit", and 1 is not booked yet
- **When** the statement is previewed
- **Then** 3 rows are possible duplicates of the manual entries
- **And** 15 rows are uncategorised, with the source "none"
- **And** 2 rows are suggested transfers to "Deposit"
- **And** 1 row is shown as not booked yet
- **And** nothing has been written

### IMP-11 · Import with the computation service down

- **Given** the computation service is not running
- **When** the user uploads and confirms a statement
- **Then** the preview and the confirm work as with the service up

### IMP-12 · Nothing is dropped silently

- **Given** a csv of 120 rows, 3 of them empty
- **When** the file is previewed
- **Then** the preview counts 117 rows read and 3 skipped as empty

### IMP-13 · Confirm is all or nothing

- **Given** a preview of 20 new rows
- **When** the user confirms and the database rejects the 15th row
- **Then** none of the 20 rows is saved

### IMP-14 · A row before the starting balance

- **Given** account "Fineco" opened with a starting balance dated 2026-03-01
- **When** a file with a row dated 2026-02-20 is previewed for "Fineco"
- **Then** the row is flagged as before the starting balance and cannot be confirmed as it is

### IMP-15 · A transfer suggestion merges with the existing side

- **Given** a `REGULAR` +500.00 on "Deposit" dated 2026-10-06
- **When** the "Checking" statement with "BONIFICO A FAVORE DI CONTO DEPOSITO", −500.00, dated 2026-10-05 is previewed
- **Then** the row is a suggested transfer to "Deposit", matching the +500.00
- **When** the user confirms the suggestion
- **Then** the −500.00 and the +500.00 are linked as a transfer, each keeping its date, and nothing is generated

### IMP-16 · The system proposes a template by its header

- **Given** template "Everyday bank", whose saved header is the row "Date, Description, Amount, Category, Status"
- **And** account "New account" with no default template
- **When** the user uploads a file for "New account" with that header, choosing no template
- **Then** the preview proposes "Everyday bank" and says it was proposed
- **When** the file's header has one more column
- **Then** no template is proposed, and the user maps the columns by hand
- **When** the template "Everyday bank, card" has the same saved header, and the first file is uploaded again
- **Then** the preview lists both templates and applies neither, and the user chooses

### IMP-17 · A notes column

- **Given** a template that maps a notes column
- **When** a row with notes "Dinner with Marco" is previewed and confirmed
- **Then** the transaction's notes are "Dinner with Marco"

### IMP-18 · A row not booked yet

- **Given** template "Everyday bank", which maps the column "Status" with the value "Booked" meaning booked
- **When** a file with 29 rows "Booked", 1 row "BOOKED", 1 row "Pending" and 1 row "On hold", a value never seen before, is previewed
- **Then** the 30 booked rows are selected and the other two are deselected, labelled "not booked yet"
- **When** the user confirms without selecting them
- **Then** 30 transactions are saved

### IMP-19 · An already imported row is shown, not importable

- **Given** the row "PAGAMENTO POS ENI 1234", −50.00, of 2026-10-04 already imported on "Checking"
- **When** a file with the same row is previewed for "Checking"
- **Then** the row is deselected, already imported, and linked to the existing transaction
- **And** the user cannot select it for import

### IMP-20 · A possible duplicate imported as new

- **Given** the situation of IMP-6
- **When** the user chooses to import the row as a new transaction and confirms
- **Then** "Checking" has two transactions of −50.00: "Fuel" and the bank's row

### IMP-21 · The template's window

- **Given** a transaction of −30.00 on "Card", dated 2026-10-01, entered by hand
- **And** template "Fineco card" with a window of 3 days
- **When** a "Card" file with a row of −30.00 dated 2026-10-06 is previewed with "Fineco card"
- **Then** the row is new
- **When** the window of "Fineco card" is 7 days and the file is previewed again
- **Then** the row is a possible duplicate of the manual transaction

### IMP-22 · Imported transactions are not candidates

- **Given** template "Fineco account" with a window of 90 days
- **And** the row "ADDEBITO SDD NETFLIX.COM", −12.99, of 2026-09-15, already imported on "Checking"
- **When** the October statement with "ADDEBITO SDD NETFLIX.COM", −12.99, of 2026-10-15 is previewed
- **Then** the October row is new, not a possible duplicate of September's

### IMP-23 · The fields of a merge

- **Given** a transaction on "Checking" entered by hand: 2026-10-31, −52.30, payee "Esselunga", category "Food › Groceries", notes "Dinner with Marco"
- **When** the row "PAGAMENTO POS ESSELUNGA MILANO 1234", −52.30, of 2026-11-02 is previewed and the user confirms the merge
- **Then** one transaction remains, with payee "Esselunga", category "Food › Groceries" and notes "Dinner with Marco"
- **And** its date is 2026-11-02, its description and imported payee are the bank's, and it has the row's hash
- **When** the same file is previewed again
- **Then** the row is already imported

### IMP-24 · The confirm finds a difference

- **Given** a preview of 20 new rows for "Checking"
- **When** another import confirms one of those rows on "Checking" before the user confirms
- **And** the user confirms
- **Then** nothing is saved
- **And** the answer is 409 Conflict with a new preview, where that row is already imported

### IMP-25 · A template that cannot work is refused

- **Given** a file with the columns "Date", "Description", "In" and "Out"
- **When** the user creates a template with sign convention `IN_OUT` and no column for money out
- **Then** it is refused, naming `columns.fields.out`, and nothing is saved
- **Given** template "Everyday bank", with sign convention `SIGNED` and the amount in "Amount"
- **When** the user changes only its sign convention, to `IN_OUT`
- **Then** the change is refused, naming the in and out columns that are missing, and the template is as it was

### IMP-26 · Deleting a template

- **Given** accounts "Checking" and "Deposit" with default template "Everyday bank", and account "Card" with default template "Everyday card"
- **When** the user deletes "Everyday bank"
- **Then** "Checking" and "Deposit" have no default template and are otherwise unchanged
- **And** "Card" still has "Everyday card"
