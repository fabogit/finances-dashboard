import {
  RuleActionType,
  RuleConditionField,
  RuleConditionsOp,
  RuleOperator,
} from '@prisma/client';
import type { CalendarDate } from '../../../common/calendar-date.js';
import {
  compileRegularExpression,
  InvalidRegularExpressionError,
  RegularExpression,
} from '../regular-expression.js';
import type {
  ActionDefinition,
  ConditionDefinition,
  RuleDefinition,
  RuleReferenceOperator,
} from './rule-definition.js';

/*
 * The engine of the rules (rules-payees.md § Evaluation): pure functions,
 * with no database, for the three places where rules run: a transaction
 * created by hand, the existing transactions, and the preview of an import
 * (#191). `compileRules` once per request, then `evaluateRules` on each row.
 *
 * An ordinary regular expression costs a hundredth of a millisecond on a
 * text, but one written to be slow costs over 10 ms, and a user can have
 * hundreds. So whoever evaluates texts of the bank uses `evaluateRulesPausing`
 * with the pause of `yielding()` (yielding.ts), one for the whole loop, which
 * lets the other requests run between two expressions. `evaluateRules` does
 * not pause: it is for a transaction with no text, on which no expression runs.
 *
 * A pause does not shorten the work. The preview of the existing transactions
 * ends a page after a time (PREVIEW_MAX_MS); whoever evaluates a whole file,
 * which has no pages, must set a limit of its own.
 */

/** What the rules read of a transaction, already written or not yet. */
export interface RuleCandidate {
  accountId: string;
  /** Whether its account is on budget: off budget there is no category (D-96). */
  isOnBudget: boolean;
  date: CalendarDate;
  /** Cents, signed. */
  amount: number;
  /** The bank's texts, null when the transaction has none. */
  description: string | null;
  importedPayee: string | null;
  bankCategory: string | null;
  payeeId: string | null;
  categoryId: string | null;
  notes: string | null;
}

/** A value, and the rule that gave it (D-13). */
export interface SetByRule<T> {
  value: T;
  ruleId: string;
}

/** The fields of a transaction that rules set. */
export const RuleSettableField = {
  PAYEE: 'payeeId',
  CATEGORY: 'categoryId',
  NOTES: 'notes',
} as const satisfies Record<string, keyof RuleCandidate>;

export type RuleSettableField =
  (typeof RuleSettableField)[keyof typeof RuleSettableField];

/** What the rules give to a transaction; null where no rule sets the field. */
export interface RuleOutcome extends Record<
  RuleSettableField,
  SetByRule<string> | null
> {
  /**
   * The account of the first "transfer to" that matches, closed or not:
   * reported, never applied. Only the import acts on it.
   */
  transferAccountId: SetByRule<string> | null;
}

/** Rules ready to be evaluated on many rows, in the order they were given. */
export type CompiledRules = readonly CompiledRule[];

/** Whether a condition holds; `payeeId` is the payee as the rules before left it. */
type Test = (row: RuleCandidate, payeeId: string | null) => boolean;

interface CompiledCondition {
  isMet: Test;
  /** Whether it runs a regular expression, before which there can be a pause. */
  isSlow: boolean;
}

interface CompiledRule {
  id: string;
  /** Whether all the conditions must hold, or at least one. */
  conditionsOp: RuleConditionsOp;
  conditions: CompiledCondition[];
  actions: ActionDefinition[];
}

/** Prepares the rules, in the user's order, for evaluateRules. */
export function compileRules(rules: readonly RuleDefinition[]): CompiledRules {
  return rules.map((rule) => ({
    id: rule.id,
    conditionsOp: rule.conditionsOp,
    conditions: rule.conditions.map((condition) => ({
      isMet: compileCondition(condition),
      isSlow: condition.operator === RuleOperator.MATCHES,
    })),
    actions: rule.actions,
  }));
}

/**
 * What the rules give to a transaction: for each field the first rule that
 * sets it wins, and each rule sees the payee the rules before it set (D-23).
 * The value the transaction already has is replaced, unless its field is in
 * `keep`: no rule touches those. The caller decides what to do with the
 * outcome; nothing is written here.
 */
export function evaluateRules(
  rules: CompiledRules,
  candidate: RuleCandidate,
  keep: ReadonlySet<RuleSettableField> = new Set(),
): RuleOutcome {
  const steps = evaluating(rules, candidate, keep);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/** As evaluateRules, awaiting `pause` before each regular expression. */
export async function evaluateRulesPausing(
  rules: CompiledRules,
  candidate: RuleCandidate,
  pause: () => Promise<void>,
): Promise<RuleOutcome> {
  const steps = evaluating(rules, candidate, new Set());
  let step = steps.next();
  while (!step.done) {
    await pause();
    step = steps.next();
  }
  return step.value;
}

/** The evaluation, which stops before each regular expression. */
function* evaluating(
  rules: CompiledRules,
  candidate: RuleCandidate,
  keep: ReadonlySet<RuleSettableField>,
): Generator<undefined, RuleOutcome> {
  const outcome: RuleOutcome = {
    payeeId: null,
    categoryId: null,
    notes: null,
    transferAccountId: null,
  };
  for (const rule of rules) {
    const payeeId = outcome.payeeId?.value ?? candidate.payeeId;
    if (!(yield* matching(rule, candidate, payeeId))) continue;
    const set = (field: RuleSettableField, value: string): void => {
      if (!keep.has(field)) outcome[field] ??= { value, ruleId: rule.id };
    };
    for (const action of rule.actions) {
      switch (action.type) {
        case RuleActionType.SET_PAYEE:
          set(RuleSettableField.PAYEE, action.payeeId);
          break;
        case RuleActionType.SET_CATEGORY:
          if (candidate.isOnBudget)
            set(RuleSettableField.CATEGORY, action.categoryId);
          break;
        case RuleActionType.SET_NOTES:
          set(RuleSettableField.NOTES, action.notes);
          break;
        case RuleActionType.TRANSFER_TO:
          outcome.transferAccountId ??= {
            value: action.accountId,
            ruleId: rule.id,
          };
          break;
        default:
          action satisfies never;
      }
    }
  }
  return outcome;
}

/** Whether a rule matches; it stops before each regular expression. */
function* matching(
  { conditionsOp, conditions }: CompiledRule,
  candidate: RuleCandidate,
  payeeId: string | null,
): Generator<undefined, boolean> {
  // With no conditions "all of them hold" would be true, and the rule would
  // match everything: it matches nothing, as in Actual Budget.
  if (conditions.length === 0) return false;
  // The rule is settled, and the other conditions are not read, by the first
  // that is met when one is enough, or by the first that is not when all must.
  const isOneEnough = conditionsOp === RuleConditionsOp.ANY;
  for (const { isMet, isSlow } of conditions) {
    if (isSlow) yield;
    if (isMet(candidate, payeeId) === isOneEnough) return isOneEnough;
  }
  return !isOneEnough;
}

function compileCondition(condition: ConditionDefinition): Test {
  switch (condition.field) {
    case RuleConditionField.DESCRIPTION:
      return onText(condition, (row) => row.description);
    case RuleConditionField.IMPORTED_PAYEE:
      return onText(condition, (row) => row.importedPayee);
    case RuleConditionField.BANK_CATEGORY:
      return onText(condition, (row) => row.bankCategory);
    case RuleConditionField.PAYEE: {
      const isMatch = onReference(condition.operator, condition.payeeIds);
      return (_row, payeeId) => isMatch(payeeId);
    }
    case RuleConditionField.ACCOUNT: {
      const isMatch = onReference(condition.operator, condition.accountIds);
      return (row) => isMatch(row.accountId);
    }
    case RuleConditionField.AMOUNT:
      return onAmount(condition, (row) => row.amount);
    case RuleConditionField.AMOUNT_IN:
      return onAmount(condition, (row) =>
        row.amount >= 0 ? row.amount : null,
      );
    case RuleConditionField.AMOUNT_OUT:
      return onAmount(condition, (row) =>
        row.amount <= 0 ? Math.abs(row.amount) : null,
      );
    case RuleConditionField.DATE: {
      const { operator, date } = condition;
      // Calendar dates compare in order as text.
      if (operator === RuleOperator.BEFORE) return (row) => row.date < date;
      if (operator === RuleOperator.AFTER) return (row) => row.date > date;
      return (row) => row.date === date;
    }
  }
}

/**
 * A test on a text of the bank, ignoring case. A transaction without the text
 * never matches, not even a negative operator.
 */
function onText(
  condition: Extract<ConditionDefinition, { values: string[] }>,
  textOf: (row: RuleCandidate) => string | null,
): Test {
  const isMatch = textTest(condition);
  return (row) => {
    const text = textOf(row);
    return text !== null && isMatch(text.toLowerCase(), text);
  };
}

function textTest({
  operator,
  values,
}: Extract<ConditionDefinition, { values: string[] }>): (
  lowered: string,
  original: string,
) => boolean {
  const wanted = new Set(values.map((value) => value.toLowerCase()));
  const [first = ''] = wanted;
  switch (operator) {
    case RuleOperator.IS:
    case RuleOperator.ONE_OF:
      return (text) => wanted.has(text);
    case RuleOperator.IS_NOT:
    case RuleOperator.NOT_ONE_OF:
      return (text) => !wanted.has(text);
    case RuleOperator.CONTAINS:
      return (text) => text.includes(first);
    case RuleOperator.DOES_NOT_CONTAIN:
      return (text) => !text.includes(first);
    case RuleOperator.STARTS_WITH:
      return (text) => text.startsWith(first);
    case RuleOperator.MATCHES: {
      const expression = accepted(values[0] ?? '');
      return (_lowered, original) => expression.test(original);
    }
  }
}

/**
 * The expression of a saved rule. One that is no longer accepted was when the
 * rule was saved, so a new version of the library refuses it: its condition
 * stops matching, instead of failing every request that runs rules. It is
 * compiled the first time a text needs it, so that a transaction entered by
 * hand, which has no text, does not pay for it.
 */
function accepted(source: string): RegularExpression {
  let expression: RegularExpression | undefined;
  const compiled = (): RegularExpression => {
    try {
      return compileRegularExpression(source);
    } catch (error) {
      if (error instanceof InvalidRegularExpressionError) {
        return { test: () => false };
      }
      throw error;
    }
  };
  return {
    test: (text) => {
      expression ??= compiled();
      return expression.test(text);
    },
  };
}

/**
 * A test on a payee or an account. With no ids left the condition is on a
 * deleted one, which no transaction has (D-91): the negative operators always
 * hold, and they hold on a transaction with no payee too.
 */
function onReference(
  operator: RuleReferenceOperator,
  ids: string[],
): (id: string | null) => boolean {
  const wanted = new Set(ids);
  const isAmong = (id: string | null) => id !== null && wanted.has(id);
  return operator === RuleOperator.IS || operator === RuleOperator.ONE_OF
    ? isAmong
    : (id) => !isAmong(id);
}

/** A test on an amount; null is an amount of the other side, never matched. */
function onAmount(
  condition: Extract<ConditionDefinition, { amount: number }>,
  amountOf: (row: RuleCandidate) => number | null,
): Test {
  const isMatch = (amount: number): boolean => {
    switch (condition.operator) {
      case RuleOperator.IS:
        return amount === condition.amount;
      case RuleOperator.GREATER_THAN:
        return amount > condition.amount;
      case RuleOperator.LESS_THAN:
        return amount < condition.amount;
      case RuleOperator.IS_BETWEEN:
        return amount >= condition.amount && amount <= condition.amountTo;
    }
  };
  return (row) => {
    const amount = amountOf(row);
    return amount !== null && isMatch(amount);
  };
}
