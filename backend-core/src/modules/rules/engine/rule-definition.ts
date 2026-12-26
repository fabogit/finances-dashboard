import {
  RuleActionType,
  RuleConditionField,
  type RuleConditionsOp,
  RuleOperator,
} from '@prisma/client';
import type { CalendarDate } from '../../../common/calendar-date.js';

/*
 * A rule as the engine reads it and as the API answers it: conditions and
 * actions by their type, each with the values of that type only. In the
 * database they are rows with a column per type (D-95); rule.mapper.ts turns
 * one into the other. The lists here say which operators go with which field;
 * the schemas of the requests and of the answers are built from them.
 */

/** The bank's texts a condition can test. */
export const TEXT_FIELDS = [
  RuleConditionField.DESCRIPTION,
  RuleConditionField.IMPORTED_PAYEE,
  RuleConditionField.BANK_CATEGORY,
] as const;

export type RuleTextField = (typeof TEXT_FIELDS)[number];

/** The amounts of one side, never negative: money in only, money out only. */
export const ONE_SIDE_AMOUNT_FIELDS = [
  RuleConditionField.AMOUNT_IN,
  RuleConditionField.AMOUNT_OUT,
] as const;

/** The amounts a condition can test: signed, and those of one side. */
export const AMOUNT_FIELDS = [
  RuleConditionField.AMOUNT,
  ...ONE_SIDE_AMOUNT_FIELDS,
] as const;

export type RuleAmountField = (typeof AMOUNT_FIELDS)[number];

/** The operators of a condition on the payee or on the account (D-93). */
export const REFERENCE_OPERATORS = [
  RuleOperator.IS,
  RuleOperator.IS_NOT,
  RuleOperator.ONE_OF,
  RuleOperator.NOT_ONE_OF,
] as const;

export type RuleReferenceOperator = (typeof REFERENCE_OPERATORS)[number];

/** The operators of a condition on a bank's text (D-93). */
export const TEXT_OPERATORS = [
  ...REFERENCE_OPERATORS,
  RuleOperator.CONTAINS,
  RuleOperator.DOES_NOT_CONTAIN,
  RuleOperator.STARTS_WITH,
  RuleOperator.MATCHES,
] as const;

export type RuleTextOperator = (typeof TEXT_OPERATORS)[number];

/** The operators on an amount with one value; IS_BETWEEN has two (D-93). */
export const ONE_AMOUNT_OPERATORS = [
  RuleOperator.IS,
  RuleOperator.GREATER_THAN,
  RuleOperator.LESS_THAN,
] as const;

export type RuleOneAmountOperator = (typeof ONE_AMOUNT_OPERATORS)[number];

/** The operators of a condition on the date (D-93). */
export const DATE_OPERATORS = [
  RuleOperator.IS,
  RuleOperator.BEFORE,
  RuleOperator.AFTER,
] as const;

export type RuleDateOperator = (typeof DATE_OPERATORS)[number];

/** A condition of a rule, by the field it tests. */
export type ConditionDefinition =
  | { field: RuleTextField; operator: RuleTextOperator; values: string[] }
  /** No payee: the condition is on a deleted one (D-91). */
  | {
      field: typeof RuleConditionField.PAYEE;
      operator: RuleReferenceOperator;
      payeeIds: string[];
    }
  /** No account: the condition is on a deleted one (D-91). */
  | {
      field: typeof RuleConditionField.ACCOUNT;
      operator: RuleReferenceOperator;
      accountIds: string[];
    }
  | {
      field: RuleAmountField;
      operator: RuleOneAmountOperator;
      amount: number;
    }
  | {
      field: RuleAmountField;
      operator: typeof RuleOperator.IS_BETWEEN;
      amount: number;
      amountTo: number;
    }
  | {
      field: typeof RuleConditionField.DATE;
      operator: RuleDateOperator;
      date: CalendarDate;
    };

/** An action of a rule, by its type; a rule has at most one of each. */
export type ActionDefinition =
  | { type: typeof RuleActionType.SET_PAYEE; payeeId: string }
  | { type: typeof RuleActionType.SET_CATEGORY; categoryId: string }
  | { type: typeof RuleActionType.SET_NOTES; notes: string }
  | { type: typeof RuleActionType.TRANSFER_TO; accountId: string };

/** A rule: its conditions, all or any of which must hold, and its actions. */
export interface RuleDefinition {
  id: string;
  conditionsOp: RuleConditionsOp;
  conditions: ConditionDefinition[];
  /** Empty when what they set was deleted (D-76, D-91). */
  actions: ActionDefinition[];
}
