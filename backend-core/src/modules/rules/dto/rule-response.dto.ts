import { z } from 'zod';
import { calendarDateSchema } from '../../../common/calendar-date.js';
import { centsSchema } from '../../../common/money.schema.js';
import {
  conditionsOpSchema,
  REFERENCE_OPERATORS,
  TEXT_FIELDS,
  TEXT_OPERATORS,
} from './rule-fields.js';

const amountFieldSchema = z.enum(['AMOUNT', 'AMOUNT_IN', 'AMOUNT_OUT']);

/** A condition of a rule: its values depend on its field (D-93). */
export const conditionResponseSchema = z
  .union([
    z.object({
      field: z.enum(TEXT_FIELDS),
      operator: z.enum(TEXT_OPERATORS),
      values: z.array(z.string()),
    }),
    z.object({
      field: z.literal('PAYEE'),
      operator: z.enum(REFERENCE_OPERATORS),
      payeeIds: z.array(z.uuid()).meta({
        description:
          'A set, in order of id. Empty: the condition is on a deleted payee, "is" and "one of" never hold, "is not" and "not one of" always do (D-91). An empty list is refused when it is sent',
      }),
    }),
    z.object({
      field: z.literal('ACCOUNT'),
      operator: z.enum(REFERENCE_OPERATORS),
      accountIds: z.array(z.uuid()).meta({
        description:
          'A set, in order of id. Empty: the condition is on a deleted account, as for a payee (D-91)',
      }),
    }),
    z.object({
      field: amountFieldSchema,
      operator: z.enum(['IS', 'GREATER_THAN', 'LESS_THAN']),
      amount: centsSchema,
    }),
    z.object({
      field: amountFieldSchema,
      operator: z.literal('IS_BETWEEN'),
      amount: centsSchema,
      amountTo: centsSchema,
    }),
    z.object({
      field: z.literal('DATE'),
      operator: z.enum(['IS', 'BEFORE', 'AFTER']),
      date: calendarDateSchema,
    }),
  ])
  .meta({ id: 'RuleCondition' });

/** An action of a rule. */
export const actionResponseSchema = z
  .discriminatedUnion('type', [
    z.object({ type: z.literal('SET_PAYEE'), payeeId: z.uuid() }),
    z.object({ type: z.literal('SET_CATEGORY'), categoryId: z.uuid() }),
    z.object({ type: z.literal('SET_NOTES'), notes: z.string() }),
    z.object({ type: z.literal('TRANSFER_TO'), accountId: z.uuid() }),
  ])
  .meta({ id: 'RuleAction' });

/** A rule: the first in the user's order that sets a field wins (D-23). */
export const ruleResponseSchema = z
  .object({
    id: z.uuid(),
    position: z.int().min(0).meta({
      description:
        'Its place in the order of the user, from the lowest; there can be gaps. It changes with POST /rules/:id/move',
    }),
    conditionsOp: conditionsOpSchema,
    conditions: z.array(conditionResponseSchema).meta({
      description: 'In the order they were sent',
    }),
    actions: z.array(actionResponseSchema).meta({
      description:
        'By type: payee, category, notes, transfer. Empty when what they set was deleted (D-76, D-91)',
    }),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'Rule' });

export type RuleResponse = z.infer<typeof ruleResponseSchema>;
