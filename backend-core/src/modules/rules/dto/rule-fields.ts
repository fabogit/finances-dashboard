import { z } from 'zod';
import { calendarDateSchema } from '../../../common/calendar-date.js';
import { idSchema } from '../../../common/id.schema.js';
import { centsSchema } from '../../../common/money.schema.js';
import { noNulCharacter } from '../../../common/text.schema.js';
import { notesSchema } from '../../transactions/dto/transaction-fields.js';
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
export const conditionsOpSchema = z.enum(['ALL', 'ANY']).meta({
  description: 'ALL: every condition must hold; ANY: at least one',
});

/** The operators of a condition on a text of the bank (D-93). */
export const TEXT_OPERATORS = [
  'IS',
  'IS_NOT',
  'ONE_OF',
  'NOT_ONE_OF',
  'CONTAINS',
  'DOES_NOT_CONTAIN',
  'STARTS_WITH',
  'MATCHES',
] as const;

/** The operators of a condition on a payee or an account (D-93). */
export const REFERENCE_OPERATORS = [
  'IS',
  'IS_NOT',
  'ONE_OF',
  'NOT_ONE_OF',
] as const;

/** The bank's texts a condition tests. */
export const TEXT_FIELDS = [
  'DESCRIPTION',
  'IMPORTED_PAYEE',
  'BANK_CATEGORY',
] as const;

/** Whether an operator takes a list of values, rather than one. */
const takesSeveral = (operator: string): boolean =>
  operator === 'ONE_OF' || operator === 'NOT_ONE_OF';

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
  .superRefine(({ operator, values }, context) => {
    if (!takesSeveral(operator) && values.length > 1) {
      context.addIssue({
        code: 'custom',
        path: ['values'],
        message: `${operator} takes one value`,
      });
    }
    // Zod runs this on an empty list too, which .min(1) has already refused.
    if (operator === 'MATCHES' && values.length > 0) {
      // The reason alone: the message of a refused request reaches the log.
      const problem = regularExpressionProblem(values[0]);
      if (problem) {
        context.addIssue({
          code: 'custom',
          path: ['values', 0],
          message: `not a regular expression that rules accept: ${problem}`,
        });
      }
    }
  });

/** The ids of a condition: at least one, each once, one unless several are taken. */
const referencesSchema = (what: 'payee' | 'account') =>
  z
    .array(idSchema)
    .min(1, { error: `choose a ${what}, or remove the condition` })
    .max(RULE_MAX_VALUES)
    .refine((ids) => new Set(ids).size === ids.length, {
      error: `the same ${what} is there twice`,
    })
    .meta({
      description: `The ${what}s, a set with no order; several only with ONE_OF and NOT_ONE_OF. Empty in an answer when they were deleted (D-91), and then refused if it is sent back`,
    });

const oneIdRefused = (field: 'payeeIds' | 'accountIds', operator: string) => ({
  code: 'custom' as const,
  path: [field],
  message: `${operator} takes one value`,
});

const payeeConditionSchema = z
  .object({
    field: z.literal('PAYEE'),
    operator: z.enum(REFERENCE_OPERATORS),
    payeeIds: referencesSchema('payee'),
  })
  .superRefine(({ operator, payeeIds }, context) => {
    if (!takesSeveral(operator) && payeeIds.length > 1) {
      context.addIssue(oneIdRefused('payeeIds', operator));
    }
  });

const accountConditionSchema = z
  .object({
    field: z.literal('ACCOUNT'),
    operator: z.enum(REFERENCE_OPERATORS),
    accountIds: referencesSchema('account'),
  })
  .superRefine(({ operator, accountIds }, context) => {
    if (!takesSeveral(operator) && accountIds.length > 1) {
      context.addIssue(oneIdRefused('accountIds', operator));
    }
  });

/** Conditions on an amount: one value, or two ends for IS_BETWEEN. */
const amountConditionSchema = <
  T extends
    | z.ZodLiteral<'AMOUNT'>
    | z.ZodEnum<{ AMOUNT_IN: 'AMOUNT_IN'; AMOUNT_OUT: 'AMOUNT_OUT' }>,
>(
  field: T,
  amount: z.ZodType<number, number>,
) =>
  z.discriminatedUnion('operator', [
    z.object({
      field,
      operator: z.enum(['IS', 'GREATER_THAN', 'LESS_THAN']),
      amount,
    }),
    z
      .object({
        field,
        operator: z.literal('IS_BETWEEN'),
        amount,
        amountTo: amount,
      })
      .refine((range) => range.amount <= range.amountTo, {
        path: ['amountTo'],
        error: 'must not be below amount',
      }),
  ]);

const dateConditionSchema = z.object({
  field: z.literal('DATE'),
  operator: z.enum(['IS', 'BEFORE', 'AFTER']),
  date: calendarDateSchema,
});

/** A condition as a request writes it: its values depend on its field (D-93). */
export const conditionInputSchema = z
  .discriminatedUnion('field', [
    textConditionSchema,
    payeeConditionSchema,
    accountConditionSchema,
    amountConditionSchema(
      z.literal('AMOUNT'),
      centsSchema.meta({ description: 'Cents, signed; both ends included' }),
    ),
    amountConditionSchema(
      z.enum(['AMOUNT_IN', 'AMOUNT_OUT']),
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
  if ('values' in condition) return condition.values.length;
  if ('payeeIds' in condition) return condition.payeeIds.length;
  if ('accountIds' in condition) return condition.accountIds.length;
  return 0;
}

/** An action as a request writes it. */
export const actionInputSchema = z
  .discriminatedUnion('type', [
    z.object({ type: z.literal('SET_PAYEE'), payeeId: idSchema }),
    z.object({
      type: z.literal('SET_CATEGORY'),
      categoryId: idSchema.meta({
        description:
          'A category, never a group (D-27); does nothing on an off-budget account (D-96)',
      }),
    }),
    z.object({
      type: z.literal('SET_NOTES'),
      notes: notesSchema.meta({ example: 'Weekly shopping' }),
    }),
    z.object({
      type: z.literal('TRANSFER_TO'),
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
