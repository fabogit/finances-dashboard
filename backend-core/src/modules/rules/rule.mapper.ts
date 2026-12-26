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

type ConditionColumns = Pick<
  ConditionRow,
  'field' | 'operator' | 'textValues' | 'amount' | 'amountTo' | 'date'
>;
type ActionColumns = Pick<
  ActionRow,
  'type' | 'payeeId' | 'categoryId' | 'accountId' | 'notes'
>;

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
export function toConditionColumns(
  condition: ConditionDefinition,
): ConditionColumns {
  const columns = {
    field: condition.field,
    operator: condition.operator,
    textValues: [],
    amount: null,
    amountTo: null,
    date: null,
  };
  switch (condition.field) {
    case RuleConditionField.DESCRIPTION:
    case RuleConditionField.IMPORTED_PAYEE:
    case RuleConditionField.BANK_CATEGORY:
      return { ...columns, textValues: condition.values };
    case RuleConditionField.PAYEE:
    case RuleConditionField.ACCOUNT:
      return columns;
    case RuleConditionField.AMOUNT:
    case RuleConditionField.AMOUNT_IN:
    case RuleConditionField.AMOUNT_OUT:
      return {
        ...columns,
        amount: condition.amount,
        amountTo:
          condition.operator === RuleOperator.IS_BETWEEN
            ? condition.amountTo
            : null,
      };
    case RuleConditionField.DATE:
      return { ...columns, date: toDbDate(condition.date) };
  }
}

/** The columns of an action: only the one of its type is set. */
export function toActionColumns(action: ActionDefinition): ActionColumns {
  const columns = {
    type: action.type,
    payeeId: null,
    categoryId: null,
    accountId: null,
    notes: null,
  };
  switch (action.type) {
    case RuleActionType.SET_PAYEE:
      return { ...columns, payeeId: action.payeeId };
    case RuleActionType.SET_CATEGORY:
      return { ...columns, categoryId: action.categoryId };
    case RuleActionType.TRANSFER_TO:
      return { ...columns, accountId: action.accountId };
    case RuleActionType.SET_NOTES:
      return { ...columns, notes: action.notes };
  }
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
