import type {
  RuleConditionField,
  RuleConditionsOp,
  RuleOperator,
} from '@prisma/client';
import type { CalendarDate } from '../../../common/calendar-date.js';

/*
 * A rule as the engine reads it and as the API answers it: conditions and
 * actions by their type, each with the values of that type only. In the
 * database they are rows with a column per type (D-95); rule.mapper.ts turns
 * one into the other.
 */

/** The bank's texts a condition can test. */
export type RuleTextField = Extract<
  RuleConditionField,
  'DESCRIPTION' | 'IMPORTED_PAYEE' | 'BANK_CATEGORY'
>;

/** The amounts a condition can test: signed, money in only, money out only. */
export type RuleAmountField = Extract<
  RuleConditionField,
  'AMOUNT' | 'AMOUNT_IN' | 'AMOUNT_OUT'
>;

/** The operators of a condition on a bank's text (D-93). */
export type RuleTextOperator = Extract<
  RuleOperator,
  | 'IS'
  | 'IS_NOT'
  | 'ONE_OF'
  | 'NOT_ONE_OF'
  | 'CONTAINS'
  | 'DOES_NOT_CONTAIN'
  | 'STARTS_WITH'
  | 'MATCHES'
>;

/** The operators of a condition on the payee or on the account (D-93). */
export type RuleReferenceOperator = Extract<
  RuleOperator,
  'IS' | 'IS_NOT' | 'ONE_OF' | 'NOT_ONE_OF'
>;

/** A condition of a rule, by the field it tests. */
export type ConditionDefinition =
  | { field: RuleTextField; operator: RuleTextOperator; values: string[] }
  /** No payee: the condition is on a deleted one (D-91). */
  | { field: 'PAYEE'; operator: RuleReferenceOperator; payeeIds: string[] }
  /** No account: the condition is on a deleted one (D-91). */
  | { field: 'ACCOUNT'; operator: RuleReferenceOperator; accountIds: string[] }
  | {
      field: RuleAmountField;
      operator: Extract<RuleOperator, 'IS' | 'GREATER_THAN' | 'LESS_THAN'>;
      amount: number;
    }
  | {
      field: RuleAmountField;
      operator: Extract<RuleOperator, 'IS_BETWEEN'>;
      amount: number;
      amountTo: number;
    }
  | {
      field: 'DATE';
      operator: Extract<RuleOperator, 'IS' | 'BEFORE' | 'AFTER'>;
      date: CalendarDate;
    };

/** An action of a rule, by its type; a rule has at most one of each. */
export type ActionDefinition =
  | { type: 'SET_PAYEE'; payeeId: string }
  | { type: 'SET_CATEGORY'; categoryId: string }
  | { type: 'SET_NOTES'; notes: string }
  | { type: 'TRANSFER_TO'; accountId: string };

/** A rule: its conditions, all or any of which must hold, and its actions. */
export interface RuleDefinition {
  id: string;
  conditionsOp: RuleConditionsOp;
  conditions: ConditionDefinition[];
  /** Empty when what they set was deleted (D-76, D-91). */
  actions: ActionDefinition[];
}
