import type {
  AccountType,
  ExpenseType,
  GoalStatus,
  RuleActionType,
  RuleConditionField,
  RuleConditionsOp,
  RuleOperator,
  SignConvention,
  TransactionKind,
} from '@prisma/client';
import type { ImportColumns } from '../modules/import-templates/import-columns.js';

/*
 * One interface per table, with every column written out: strict where the
 * Prisma input types are loose (a `Date | string`, an optional id), so that the
 * generator and its validation read the rows without guessing. A missing
 * required column, or a wrong type, fails to compile at `createMany`; an extra
 * column or a missing optional one does not, and only `seed.e2e-spec.ts` can
 * show it. Every id and timestamp is set by the generator, not
 * by the database, so that two runs give identical data (D-132).
 */
interface Row {
  id: string;
  createdAt: Date;
  updatedAt: Date;
}
interface OwnedRow extends Row {
  userId: string;
}

export interface UserRow extends Row {
  timeZone: string;
}
export interface AccountRow extends OwnedRow {
  name: string;
  nameKey: string;
  type: AccountType;
  isOnBudget: boolean;
  currency: string;
  institution: string | null;
  defaultImportTemplateId: string | null;
  closedAt: Date | null;
}
export interface TransactionRow extends OwnedRow {
  accountId: string;
  kind: TransactionKind;
  date: Date;
  time: Date | null;
  amount: number;
  categoryId: string | null;
  payeeId: string | null;
  notes: string | null;
  transferId: string | null;
  description: string | null;
  importedPayee: string | null;
  bankCategory: string | null;
  bankId: string | null;
  importHash: string | null;
}
export interface CategoryGroupRow extends OwnedRow {
  name: string;
  nameKey: string;
  isIncome: boolean;
}
export interface CategoryRow extends OwnedRow {
  groupId: string;
  name: string;
  nameKey: string;
  expenseType: ExpenseType | null;
  systemKey: string | null;
}
export interface PayeeRow extends OwnedRow {
  name: string;
  nameKey: string;
  defaultCategoryId: string | null;
}
export interface ImportTemplateRow extends OwnedRow {
  name: string;
  nameKey: string;
  startRow: number | null;
  delimiter: string | null;
  columns: ImportColumns;
  dateFormat: string;
  decimalSeparator: string;
  signConvention: SignConvention;
  bookedValue: string | null;
  matchWindowDays: number;
  header: string[];
  payeePrefixes: string[];
  genericTexts: string[];
}
export interface ImportTemplateMappingRow extends OwnedRow {
  templateId: string;
  bankCategory: string;
  categoryId: string;
}
export interface RuleRow extends OwnedRow {
  position: number;
  conditionsOp: RuleConditionsOp;
}
export interface RuleConditionRow extends OwnedRow {
  ruleId: string;
  position: number;
  field: RuleConditionField;
  operator: RuleOperator;
  textValues: string[];
  amount: number | null;
  amountTo: number | null;
  date: Date | null;
}
export interface RuleConditionReferenceRow extends OwnedRow {
  conditionId: string;
  payeeId: string | null;
  accountId: string | null;
}
export interface RuleActionRow extends OwnedRow {
  ruleId: string;
  type: RuleActionType;
  payeeId: string | null;
  categoryId: string | null;
  accountId: string | null;
  notes: string | null;
}
export interface MonthlyBudgetRow extends OwnedRow {
  categoryId: string;
  month: Date;
  amount: number | null;
  percentOfIncome: number | null;
}
export interface SavingsGoalRow extends OwnedRow {
  name: string;
  nameKey: string;
  targetAmount: number;
  targetDate: Date | null;
  accountId: string;
  status: GoalStatus;
  activeAccountId: string | null;
  activeNameKey: string | null;
}

/**
 * Everything a profile writes, as rows in memory, one list per table. Each row
 * carries its `userId` and every reference as a scalar id: nothing is connected
 * through a nested `connect` (D-111, multi-tenancy-flow.md).
 */
export interface SeedData {
  users: UserRow[];
  categoryGroups: CategoryGroupRow[];
  categories: CategoryRow[];
  payees: PayeeRow[];
  importTemplates: ImportTemplateRow[];
  importTemplateMappings: ImportTemplateMappingRow[];
  accounts: AccountRow[];
  transactions: TransactionRow[];
  rules: RuleRow[];
  ruleConditions: RuleConditionRow[];
  ruleConditionReferences: RuleConditionReferenceRow[];
  ruleActions: RuleActionRow[];
  monthlyBudgets: MonthlyBudgetRow[];
  savingsGoals: SavingsGoalRow[];
}

/** An empty `SeedData`, to be filled or merged. */
export function emptySeedData(): SeedData {
  return {
    users: [],
    categoryGroups: [],
    categories: [],
    payees: [],
    importTemplates: [],
    importTemplateMappings: [],
    accounts: [],
    transactions: [],
    rules: [],
    ruleConditions: [],
    ruleConditionReferences: [],
    ruleActions: [],
    monthlyBudgets: [],
    savingsGoals: [],
  };
}

/** Puts the rows of several users' data together, table by table. */
export function mergeSeedData(...parts: SeedData[]): SeedData {
  const merged = emptySeedData();
  for (const part of parts) {
    for (const table of Object.keys(merged) as (keyof SeedData)[]) {
      (merged[table] as unknown[]).push(...part[table]);
    }
  }
  return merged;
}
