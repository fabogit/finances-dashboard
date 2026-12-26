import {
  Prisma,
  RuleActionType,
  RuleConditionField,
  RuleOperator,
} from '@prisma/client';
import { fromDbDate, toDbDate } from '../../common/calendar-date.js';
import { RuleResponse } from './dto/rule-response.dto.js';
import type {
  ActionDefinition,
  ConditionDefinition,
  RuleAmountField,
  RuleDateOperator,
  RuleDefinition,
  RuleOneAmountOperator,
  RuleReferenceOperator,
  RuleTextField,
  RuleTextOperator,
} from './engine/rule-definition.js';

/** What a read of a rule brings with it, each list in the order it is shown. */
export const RULE_PARTS = {
  conditions: {
    include: { references: true },
    orderBy: [{ position: 'asc' }, { id: 'asc' }],
  },
  // The order of the enum: payee, category, notes, transfer.
  actions: { orderBy: { type: 'asc' } },
} satisfies Prisma.RuleInclude;

/** A rule with its conditions, their references and its actions. */
export type RuleRow = Prisma.RuleGetPayload<{ include: typeof RULE_PARTS }>;

type ConditionRow = RuleRow['conditions'][number];
type ActionRow = RuleRow['actions'][number];

/** The rule of a row, as the engine evaluates it. */
export function toRuleDefinition(row: RuleRow): RuleDefinition {
  return {
    id: row.id,
    conditionsOp: row.conditionsOp,
    conditions: row.conditions.map(toCondition),
    actions: row.actions.map(toAction),
  };
}

/** The response of a rule. */
export function toRuleResponse(row: RuleRow): RuleResponse {
  return {
    ...toRuleDefinition(row),
    position: row.position,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The columns of a condition; its payees and accounts are rows of their own. */
export function toConditionColumns(condition: ConditionDefinition) {
  return {
    field: condition.field,
    operator: condition.operator,
    textValues: 'values' in condition ? condition.values : [],
    amount: 'amount' in condition ? condition.amount : null,
    amountTo: 'amountTo' in condition ? condition.amountTo : null,
    date: 'date' in condition ? toDbDate(condition.date) : null,
  };
}

/** The columns of an action: only the one of its type is set. */
export function toActionColumns(action: ActionDefinition) {
  return {
    type: action.type,
    payeeId: action.type === RuleActionType.SET_PAYEE ? action.payeeId : null,
    categoryId:
      action.type === RuleActionType.SET_CATEGORY ? action.categoryId : null,
    accountId:
      action.type === RuleActionType.TRANSFER_TO ? action.accountId : null,
    notes: action.type === RuleActionType.SET_NOTES ? action.notes : null,
  };
}

/*
 * The schema of the requests lets a field have only its own operators and
 * values (dto/rule-fields.ts), and the seed checks the same, so the operator
 * of a row is one of its field.
 */
function toCondition(row: ConditionRow): ConditionDefinition {
  switch (row.field) {
    case RuleConditionField.DESCRIPTION:
    case RuleConditionField.IMPORTED_PAYEE:
    case RuleConditionField.BANK_CATEGORY:
      return {
        field: row.field satisfies RuleTextField,
        operator: row.operator as RuleTextOperator,
        values: row.textValues,
      };
    case RuleConditionField.PAYEE:
      return {
        field: row.field,
        operator: row.operator as RuleReferenceOperator,
        payeeIds: idsOf(row, ({ payeeId }) => payeeId),
      };
    case RuleConditionField.ACCOUNT:
      return {
        field: row.field,
        operator: row.operator as RuleReferenceOperator,
        accountIds: idsOf(row, ({ accountId }) => accountId),
      };
    case RuleConditionField.AMOUNT:
    case RuleConditionField.AMOUNT_IN:
    case RuleConditionField.AMOUNT_OUT:
      return toAmountCondition(row, row.field);
    case RuleConditionField.DATE:
      return {
        field: row.field,
        operator: row.operator as RuleDateOperator,
        date: fromDbDate(present(row.date, row)),
      };
  }
}

function toAmountCondition(
  row: ConditionRow,
  field: RuleAmountField,
): ConditionDefinition {
  const amount = present(row.amount, row);
  return row.operator === RuleOperator.IS_BETWEEN
    ? {
        field,
        operator: row.operator,
        amount,
        amountTo: present(row.amountTo, row),
      }
    : {
        field,
        operator: row.operator as RuleOneAmountOperator,
        amount,
      };
}

function toAction(row: ActionRow): ActionDefinition {
  switch (row.type) {
    case RuleActionType.SET_PAYEE:
      return { type: row.type, payeeId: present(row.payeeId, row) };
    case RuleActionType.SET_CATEGORY:
      return { type: row.type, categoryId: present(row.categoryId, row) };
    case RuleActionType.SET_NOTES:
      return { type: row.type, notes: present(row.notes, row) };
    case RuleActionType.TRANSFER_TO:
      return { type: row.type, accountId: present(row.accountId, row) };
  }
}

/** The payees or the accounts of a condition, in order of id. */
function idsOf(
  row: ConditionRow,
  idOf: (reference: ConditionRow['references'][number]) => string | null,
): string[] {
  return row.references
    .map(idOf)
    .filter((id) => id !== null)
    .toSorted();
}

/** The value of a column that the type of the row requires. */
function present<T>(value: T | null, { id }: { id: string }): T {
  if (value === null) throw new Error(`The rule row ${id} lacks its value`);
  return value;
}
