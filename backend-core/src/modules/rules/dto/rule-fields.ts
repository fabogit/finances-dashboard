import {
  RuleActionType,
  RuleConditionField,
  RuleConditionsOp,
  RuleOperator,
} from '@prisma/client';
import { z } from 'zod';
import { calendarDateSchema } from '../../../common/calendar-date.js';
import { idSchema } from '../../../common/id.schema.js';
import { centsSchema } from '../../../common/money.schema.js';
import { noNulCharacter } from '../../../common/text.schema.js';
import { notesSchema } from '../../transactions/dto/transaction-fields.js';
import {
  DATE_OPERATORS,
  ONE_AMOUNT_OPERATORS,
  ONE_SIDE_AMOUNT_FIELDS,
  REFERENCE_OPERATORS,
  type RuleReferenceOperator,
  TEXT_FIELDS,
  TEXT_OPERATORS,
} from '../engine/rule-definition.js';
import { regularExpressionProblem } from '../regular-expression.js';

/** The most conditions of a rule: far more than a rule that a person can read. */
export const RULE_MAX_CONDITIONS = 20;

/**
 * The most values in a whole rule: the texts, the payees and the accounts of
 * all its conditions together, whatever their operator. With texts of
 * RULE_TEXT_MAX_LENGTH characters of three bytes the largest rule is about 64
 * kB, inside the 100 kB of a JSON body.
 */
export const RULE_MAX_VALUES = 100;

/** The longest text of a condition: longer than the name or the wording it looks for. */
export const RULE_TEXT_MAX_LENGTH = 200;

/** Whether all conditions of a rule must hold, or at least one. */
export const conditionsOpSchema = z.enum(RuleConditionsOp).meta({
  description: 'ALL: every condition must hold; ANY: at least one',
});

/** Whether an operator takes a list of values, rather than one. */
const canTakeSeveral = (operator: RuleOperator): boolean =>
  operator === RuleOperator.ONE_OF || operator === RuleOperator.NOT_ONE_OF;

/** Kept as written: the last space of "POS " is part of what it looks for. */
const textValueSchema = z
  .string()
  .min(1)
  .max(RULE_TEXT_MAX_LENGTH)
  .check(noNulCharacter)
  .refine((text) => text.trim() !== '', { error: 'must not be only spaces' });

const textConditionSchema = z
  .object({
    field: z.enum(TEXT_FIELDS),
    operator: z.enum(TEXT_OPERATORS),
    values: z
      .array(textValueSchema)
      .min(1)
      .max(RULE_MAX_VALUES)
      .meta({
        description:
          'Plain texts, compared ignoring case; several only with ONE_OF and NOT_ONE_OF. With MATCHES, a regular expression in the syntax of RE2: no lookahead, lookbehind nor backreference',
        example: ['ESSELUNGA'],
      }),
  })
  .superRefine((condition, context) => {
    const { operator, values } = condition;
    if (!canTakeSeveral(operator) && values.length > 1) {
      context.addIssue({
        code: 'custom',
        path: ['values' satisfies keyof typeof condition],
        message: `${operator} takes one value`,
      });
    }
    // Zod runs this on an empty list too, which .min(1) has already refused.
    if (operator === RuleOperator.MATCHES && values.length > 0) {
      // The reason alone: the message of a refused request reaches the log.
      const problem = regularExpressionProblem(values[0]);
      if (problem) {
        context.addIssue({
          code: 'custom',
          path: ['values' satisfies keyof typeof condition, 0],
          message: `not a regular expression that rules accept: ${problem}`,
        });
      }
    }
  });

/** The two lists of ids a condition can have: what they name, and their field. */
const REFERENCES = {
  PAYEE: { name: 'payee', field: 'payeeIds' },
  ACCOUNT: { name: 'account', field: 'accountIds' },
} as const;

type References = (typeof REFERENCES)[keyof typeof REFERENCES];

/** The ids of a condition: at least one, each once, one unless several are taken. */
const referencesSchema = ({ name }: References) =>
  z
    .array(idSchema)
    .min(1, { error: `choose a ${name}, or remove the condition` })
    .max(RULE_MAX_VALUES)
    .refine((ids) => new Set(ids).size === ids.length, {
      error: `the same ${name} is there twice`,
    })
    .meta({
      description: `The ${name}s, a set with no order; several only with ONE_OF and NOT_ONE_OF. Empty in an answer when they were deleted (D-91), and then refused if it is sent back`,
    });

const oneIdRefused = (
  { field }: References,
  operator: RuleReferenceOperator,
) => ({
  code: 'custom' as const,
  path: [field],
  message: `${operator} takes one value`,
});

const payeeConditionSchema = z
  .object({
    field: z.literal(RuleConditionField.PAYEE),
    operator: z.enum(REFERENCE_OPERATORS),
    [REFERENCES.PAYEE.field]: referencesSchema(REFERENCES.PAYEE),
  })
  .superRefine(({ operator, payeeIds }, context) => {
    if (!canTakeSeveral(operator) && payeeIds.length > 1) {
      context.addIssue(oneIdRefused(REFERENCES.PAYEE, operator));
    }
  });

const accountConditionSchema = z
  .object({
    field: z.literal(RuleConditionField.ACCOUNT),
    operator: z.enum(REFERENCE_OPERATORS),
    [REFERENCES.ACCOUNT.field]: referencesSchema(REFERENCES.ACCOUNT),
  })
  .superRefine(({ operator, accountIds }, context) => {
    if (!canTakeSeveral(operator) && accountIds.length > 1) {
      context.addIssue(oneIdRefused(REFERENCES.ACCOUNT, operator));
    }
  });

/** Conditions on an amount: one value, or two ends for IS_BETWEEN. */
const amountConditionSchema = <
  T extends
    | z.ZodLiteral<typeof RuleConditionField.AMOUNT>
    | z.ZodEnum<{ [F in (typeof ONE_SIDE_AMOUNT_FIELDS)[number]]: F }>,
>(
  field: T,
  amount: z.ZodType<number, number>,
) => {
  const range = {
    field,
    operator: z.literal(RuleOperator.IS_BETWEEN),
    amount,
    amountTo: amount,
  };
  return z.discriminatedUnion('operator', [
    z.object({
      field,
      operator: z.enum(ONE_AMOUNT_OPERATORS),
      amount,
    }),
    z.object(range).refine((ends) => ends.amount <= ends.amountTo, {
      path: ['amountTo' satisfies keyof typeof range],
      error: 'must not be below amount',
    }),
  ]);
};

const dateConditionSchema = z.object({
  field: z.literal(RuleConditionField.DATE),
  operator: z.enum(DATE_OPERATORS),
  date: calendarDateSchema,
});

/** A condition as a request writes it: its values depend on its field (D-93). */
export const conditionInputSchema = z
  .discriminatedUnion('field', [
    textConditionSchema,
    payeeConditionSchema,
    accountConditionSchema,
    amountConditionSchema(
      z.literal(RuleConditionField.AMOUNT),
      centsSchema.meta({ description: 'Cents, signed; both ends included' }),
    ),
    amountConditionSchema(
      z.enum(ONE_SIDE_AMOUNT_FIELDS),
      centsSchema.min(0).meta({
        description:
          'Cents, zero or more, on money in only or on money out only; both ends included',
      }),
    ),
    dateConditionSchema,
  ])
  .meta({ id: 'RuleConditionInput' });

/** The conditions of a rule as a request writes them, in the order to show them. */
export const conditionsSchema = z
  .array(conditionInputSchema)
  .min(1)
  .max(RULE_MAX_CONDITIONS)
  .refine(
    (conditions) =>
      conditions.reduce((sum, condition) => sum + valuesIn(condition), 0) <=
      RULE_MAX_VALUES,
    {
      error: `at most ${RULE_MAX_VALUES} texts, payees and accounts in the whole rule`,
    },
  )
  .meta({
    description: `At least one. Answered in the order they are sent, which has no effect on the evaluation. At most ${RULE_MAX_VALUES} texts, payees and accounts in all of them together`,
  });

/** How many texts, payees or accounts a condition has; an amount or a date is none. */
function valuesIn(condition: z.infer<typeof conditionInputSchema>): number {
  switch (condition.field) {
    case RuleConditionField.DESCRIPTION:
    case RuleConditionField.IMPORTED_PAYEE:
    case RuleConditionField.BANK_CATEGORY:
      return condition.values.length;
    case RuleConditionField.PAYEE:
      return condition.payeeIds.length;
    case RuleConditionField.ACCOUNT:
      return condition.accountIds.length;
    case RuleConditionField.AMOUNT:
    case RuleConditionField.AMOUNT_IN:
    case RuleConditionField.AMOUNT_OUT:
    case RuleConditionField.DATE:
      return 0;
  }
}

/** An action as a request writes it. */
export const actionInputSchema = z
  .discriminatedUnion('type', [
    z.object({ type: z.literal(RuleActionType.SET_PAYEE), payeeId: idSchema }),
    z.object({
      type: z.literal(RuleActionType.SET_CATEGORY),
      categoryId: idSchema.meta({
        description:
          'A category, never a group (D-27); does nothing on an off-budget account (D-96)',
      }),
    }),
    z.object({
      type: z.literal(RuleActionType.SET_NOTES),
      notes: notesSchema.meta({ example: 'Weekly shopping' }),
    }),
    z.object({
      type: z.literal(RuleActionType.TRANSFER_TO),
      accountId: idSchema.meta({
        description:
          'The account of the other side. Only the import suggests the transfer; elsewhere it does nothing',
      }),
    }),
  ])
  .meta({ id: 'RuleActionInput' });

/** The actions of a rule as a request writes them: one of each type at most. */
export const actionsSchema = z
  .array(actionInputSchema)
  .min(1)
  .max(actionInputSchema.options.length)
  .refine(
    (actions) =>
      new Set(actions.map(({ type }) => type)).size === actions.length,
    { error: 'one action of each type at most' },
  )
  .meta({
    description:
      'At least one, and one of each type at most. Their order has no effect',
  });
