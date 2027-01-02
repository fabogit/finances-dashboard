/*
 * The codes of the API: what an error answers in `error` (D-140). Each code is
 * defined here once, in the object of its area, and read by the exception that
 * throws it, by the table that documents it in Swagger and by the controllers.
 * A module borrows the codes of another area when its routes answer them.
 */

/** Refusals about an account, its starting balance and its closing. */
export const AccountErrorCode = {
  ACCOUNT_NOT_FOUND: 'ACCOUNT_NOT_FOUND',
  ACCOUNT_NAME_TAKEN: 'ACCOUNT_NAME_TAKEN',
  ACCOUNT_CLOSED: 'ACCOUNT_CLOSED',
  ACCOUNT_HAS_FUTURE_TRANSACTIONS: 'ACCOUNT_HAS_FUTURE_TRANSACTIONS',
  ACCOUNT_HAS_GOAL: 'ACCOUNT_HAS_GOAL',
  ACCOUNT_HAS_TRANSACTIONS: 'ACCOUNT_HAS_TRANSACTIONS',
  ACCOUNT_BUSY: 'ACCOUNT_BUSY',
  ADJUSTMENT_OUT_OF_RANGE: 'ADJUSTMENT_OUT_OF_RANGE',
  CATEGORY_REQUIRED: 'CATEGORY_REQUIRED',
  CLOSING_BALANCE_OUT_OF_RANGE: 'CLOSING_BALANCE_OUT_OF_RANGE',
  DATE_BEFORE_STARTING_BALANCE: 'DATE_BEFORE_STARTING_BALANCE',
  STARTING_BALANCE_AFTER_TRANSACTION: 'STARTING_BALANCE_AFTER_TRANSACTION',
  TRANSFER_ACCOUNT_REQUIRED: 'TRANSFER_ACCOUNT_REQUIRED',
  UNKNOWN_ACCOUNT: 'UNKNOWN_ACCOUNT',
  UNKNOWN_DEFAULT_IMPORT_TEMPLATE: 'UNKNOWN_DEFAULT_IMPORT_TEMPLATE',
} as const;

export type AccountErrorCode =
  (typeof AccountErrorCode)[keyof typeof AccountErrorCode];

/** Refusals about a category or a category group. */
export const CategoryErrorCode = {
  CATEGORY_NOT_FOUND: 'CATEGORY_NOT_FOUND',
  CATEGORY_GROUP_NOT_FOUND: 'CATEGORY_GROUP_NOT_FOUND',
  CATEGORY_NAME_TAKEN: 'CATEGORY_NAME_TAKEN',
  CATEGORY_GROUP_NAME_TAKEN: 'CATEGORY_GROUP_NAME_TAKEN',
  CATEGORY_BUSY: 'CATEGORY_BUSY',
  DELETION_TARGET_IN_GROUP: 'DELETION_TARGET_IN_GROUP',
  DELETION_TARGET_IS_SELF: 'DELETION_TARGET_IS_SELF',
  EXPENSE_TYPE_ON_INCOME: 'EXPENSE_TYPE_ON_INCOME',
  INCOME_SPENDING_MISMATCH: 'INCOME_SPENDING_MISMATCH',
  UNKNOWN_CATEGORY: 'UNKNOWN_CATEGORY',
  UNKNOWN_DELETION_TARGET: 'UNKNOWN_DELETION_TARGET',
  UNKNOWN_GROUP: 'UNKNOWN_GROUP',
} as const;

export type CategoryErrorCode =
  (typeof CategoryErrorCode)[keyof typeof CategoryErrorCode];

/** Refusals about a payee. */
export const PayeeErrorCode = {
  PAYEE_NOT_FOUND: 'PAYEE_NOT_FOUND',
  PAYEE_NAME_TAKEN: 'PAYEE_NAME_TAKEN',
  PAYEE_BUSY: 'PAYEE_BUSY',
  MERGE_TARGET_IS_SELF: 'MERGE_TARGET_IS_SELF',
  UNKNOWN_DEFAULT_CATEGORY: 'UNKNOWN_DEFAULT_CATEGORY',
  UNKNOWN_MERGE_TARGET: 'UNKNOWN_MERGE_TARGET',
  UNKNOWN_PAYEE: 'UNKNOWN_PAYEE',
} as const;

export type PayeeErrorCode =
  (typeof PayeeErrorCode)[keyof typeof PayeeErrorCode];

/** Refusals about a transaction, transfers included. */
export const TransactionErrorCode = {
  TRANSACTION_NOT_FOUND: 'TRANSACTION_NOT_FOUND',
  AMOUNTS_NOT_OPPOSITE: 'AMOUNTS_NOT_OPPOSITE',
  CATEGORY_NOT_ALLOWED: 'CATEGORY_NOT_ALLOWED',
  COUNTERPART_BEFORE_STARTING_BALANCE: 'COUNTERPART_BEFORE_STARTING_BALANCE',
  KIND_NOT_CONVERTIBLE: 'KIND_NOT_CONVERTIBLE',
  NOTES_DIFFER: 'NOTES_DIFFER',
  NOT_TRANSFERABLE: 'NOT_TRANSFERABLE',
  PAYEE_NOT_ALLOWED: 'PAYEE_NOT_ALLOWED',
  STARTING_BALANCE_READ_ONLY: 'STARTING_BALANCE_READ_ONLY',
  TRANSFER_AMOUNT_OUT_OF_RANGE: 'TRANSFER_AMOUNT_OUT_OF_RANGE',
  TRANSFER_AMOUNT_ZERO: 'TRANSFER_AMOUNT_ZERO',
  TRANSFER_SAME_ACCOUNT: 'TRANSFER_SAME_ACCOUNT',
  UNKNOWN_TRANSACTION: 'UNKNOWN_TRANSACTION',
} as const;

export type TransactionErrorCode =
  (typeof TransactionErrorCode)[keyof typeof TransactionErrorCode];

/** Refusals about the rules of the user. */
export const RuleErrorCode = {
  RULE_NOT_FOUND: 'RULE_NOT_FOUND',
  PREVIEW_OUTDATED: 'PREVIEW_OUTDATED',
  RULES_BUSY: 'RULES_BUSY',
  UNKNOWN_RULE: 'UNKNOWN_RULE',
} as const;

export type RuleErrorCode = (typeof RuleErrorCode)[keyof typeof RuleErrorCode];

/** Refusals about an import template. */
export const ImportTemplateErrorCode = {
  IMPORT_TEMPLATE_NOT_FOUND: 'IMPORT_TEMPLATE_NOT_FOUND',
  IMPORT_TEMPLATE_NAME_TAKEN: 'IMPORT_TEMPLATE_NAME_TAKEN',
  IMPORT_TEMPLATE_INCONSISTENT: 'IMPORT_TEMPLATE_INCONSISTENT',
  IMPORT_TEMPLATE_BUSY: 'IMPORT_TEMPLATE_BUSY',
} as const;

export type ImportTemplateErrorCode =
  (typeof ImportTemplateErrorCode)[keyof typeof ImportTemplateErrorCode];

/** Why a whole bank file is refused. No row of it is read (#190). */
export const BankFileErrorCode = {
  EMPTY_FILE: 'EMPTY_FILE',
  NOT_XLSX_NOR_UTF8: 'NOT_XLSX_NOR_UTF8',
  OLD_OR_PROTECTED_EXCEL: 'OLD_OR_PROTECTED_EXCEL',
  UNREADABLE_XLSX: 'UNREADABLE_XLSX',
  FILE_TOO_LARGE_INSIDE: 'FILE_TOO_LARGE_INSIDE',
  TOO_MANY_ROWS: 'TOO_MANY_ROWS',
  TOO_MANY_CELLS: 'TOO_MANY_CELLS',
  QUOTE_NOT_CLOSED: 'QUOTE_NOT_CLOSED',
  DELIMITER_MISSING: 'DELIMITER_MISSING',
  COLUMNS_NOT_FOUND: 'COLUMNS_NOT_FOUND',
  COLUMN_REPEATED: 'COLUMN_REPEATED',
  COLUMN_OUT_OF_RANGE: 'COLUMN_OUT_OF_RANGE',
} as const;

export type BankFileErrorCode =
  (typeof BankFileErrorCode)[keyof typeof BankFileErrorCode];

/** Refusals of the preview of an import, besides those of its file. */
export const ImportErrorCode = {
  RULES_TOO_SLOW: 'RULES_TOO_SLOW',
  TOO_MUCH_TEXT: 'TOO_MUCH_TEXT',
  UNKNOWN_IMPORT_TEMPLATE: 'UNKNOWN_IMPORT_TEMPLATE',
} as const;

export type ImportErrorCode =
  (typeof ImportErrorCode)[keyof typeof ImportErrorCode];

/** Refusals of an uploaded file. */
export const UploadErrorCode = {
  UPLOAD_LENGTH_REQUIRED: 'UPLOAD_LENGTH_REQUIRED',
  UPLOAD_TOO_LARGE: 'UPLOAD_TOO_LARGE',
} as const;

export type UploadErrorCode =
  (typeof UploadErrorCode)[keyof typeof UploadErrorCode];

/** Refusals of a request before it reaches a route (D-156). */
export const RequestErrorCode = {
  CROSS_SITE_REQUEST: 'CROSS_SITE_REQUEST',
  HOST_NOT_ALLOWED: 'HOST_NOT_ALLOWED',
} as const;

export type RequestErrorCode =
  (typeof RequestErrorCode)[keyof typeof RequestErrorCode];

/** Failures of a call to backend-science. */
export const ScienceErrorCode = {
  SCIENCE_BAD_RESPONSE: 'SCIENCE_BAD_RESPONSE',
  SCIENCE_TIMEOUT: 'SCIENCE_TIMEOUT',
  SCIENCE_UNAVAILABLE: 'SCIENCE_UNAVAILABLE',
} as const;

export type ScienceErrorCode =
  (typeof ScienceErrorCode)[keyof typeof ScienceErrorCode];

/** What the global filter answers for an error that carries no code (D-137). */
export const FilterErrorCode = {
  DB_CONFLICT: 'DB_CONFLICT',
  DB_FOREIGN_KEY: 'DB_FOREIGN_KEY',
  DB_NOT_FOUND: 'DB_NOT_FOUND',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export type FilterErrorCode =
  (typeof FilterErrorCode)[keyof typeof FilterErrorCode];

/** Every object of codes, for the test that no code is defined twice. */
export const API_ERROR_CODE_AREAS = [
  AccountErrorCode,
  CategoryErrorCode,
  PayeeErrorCode,
  TransactionErrorCode,
  RuleErrorCode,
  ImportTemplateErrorCode,
  BankFileErrorCode,
  ImportErrorCode,
  UploadErrorCode,
  RequestErrorCode,
  ScienceErrorCode,
  FilterErrorCode,
] as const;

/** A code of the API. */
export type ApiErrorCode =
  | AccountErrorCode
  | CategoryErrorCode
  | PayeeErrorCode
  | TransactionErrorCode
  | RuleErrorCode
  | ImportTemplateErrorCode
  | BankFileErrorCode
  | ImportErrorCode
  | UploadErrorCode
  | RequestErrorCode
  | ScienceErrorCode
  | FilterErrorCode;
