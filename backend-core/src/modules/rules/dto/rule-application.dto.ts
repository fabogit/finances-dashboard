import { z } from 'zod';
import { calendarDateSchema } from '../../../common/calendar-date.js';
import { idSchema } from '../../../common/id.schema.js';
import { centsSchema } from '../../../common/money.schema.js';
import {
  cursorSchema,
  endsInOrder,
  transactionFilterFields,
} from '../../transactions/dto/search-transactions.dto.js';

/** The most rules a request names; `null` stands for all of them. */
export const APPLICATION_MAX_RULES = 100;

/**
 * The most transactions one request evaluates or changes, and so the most
 * changes of a page of the preview: a page is always confirmed with one
 * request. It is more than the 200 of the search because it follows from the
 * confirmation, whose 500 items are 46 kB of the 100 kB of a JSON body.
 */
export const APPLICATION_MAX_TRANSACTIONS = 500;

/** The changes a page shows when the request names no `limit`, as in the search. */
export const PREVIEW_DEFAULT_LIMIT = 50;

const areUnique = (ids: string[]): boolean => new Set(ids).size === ids.length;

const ruleIdsSchema = z
  .array(idSchema)
  .min(1)
  .max(APPLICATION_MAX_RULES)
  .refine(areUnique, { error: 'the same rule is there twice' })
  .nullable()
  .meta({
    description:
      'The rules to apply; null for all of them. They run in the order of the user, not in the order of this list',
  });

/**
 * The preview of the rules on existing transactions: the rules, and the
 * filters of the search. Only REGULAR transactions are read, so there is no
 * filter on the kind.
 */
export const applicationPreviewRequestSchema = z
  .object({
    ruleIds: ruleIdsSchema,
    ...transactionFilterFields,
    limit: z.int().min(1).max(APPLICATION_MAX_TRANSACTIONS).optional().meta({
      description:
        'The most changes a page shows, not the transactions it reads. Up to 500, more than the 200 of the search, because a page is confirmed with one request',
      default: PREVIEW_DEFAULT_LIMIT,
    }),
    cursor: cursorSchema.optional().meta({
      description:
        'The nextCursor of the previous page, with the same rules and filters',
    }),
  })
  .superRefine(endsInOrder)
  .meta({ id: 'RuleApplicationPreviewRequest' });

export type ApplicationPreviewRequestDto = z.infer<
  typeof applicationPreviewRequestSchema
>;

/**
 * What the preview says of a transaction and of what the rules give it, in 22
 * characters: the confirmation sends it back, and it no longer matches when
 * either changed.
 */
const versionSchema = z.string().regex(/^[\w-]{22}$/);

/** The transactions to change, one by one, as the preview showed them (RUL-6). */
export const applicationRequestSchema = z
  .object({
    ruleIds: ruleIdsSchema.meta({
      description:
        'The same rules as in the preview; null for all of them. They run in the order of the user',
    }),
    items: z
      .array(
        z.object({
          transactionId: idSchema,
          version: versionSchema.meta({
            description: 'The version that the preview gave',
          }),
        }),
      )
      .min(1)
      .max(APPLICATION_MAX_TRANSACTIONS)
      .refine((items) => areUnique(items.map((item) => item.transactionId)), {
        error: 'the same transaction is there twice',
      }),
  })
  .meta({ id: 'RuleApplicationRequest' });

export type ApplicationRequestDto = z.infer<typeof applicationRequestSchema>;

/** A field that a rule changes: its value now, its value then, and the rule. */
const fieldChange = <T extends z.ZodType<string, string>>(
  value: T,
  what: string,
) =>
  z
    .object({
      from: value.nullable().meta({
        description: `The ${what} now; null when there is none`,
      }),
      to: value.meta({ description: `The ${what} that the rule sets` }),
      ruleId: z.uuid().meta({ description: 'The rule that sets it (D-13)' }),
    })
    .nullable()
    .meta({ description: `The change of the ${what}; null when it stays` });

/** A page of the preview: nothing is written. */
export const applicationPreviewSchema = z
  .object({
    changes: z
      .array(
        z.object({
          transactionId: z.uuid(),
          version: versionSchema.meta({
            description: 'To send with the confirmation; it has no other use',
          }),
          accountId: z.uuid(),
          date: calendarDateSchema,
          amount: centsSchema,
          description: z.string().nullable().meta({
            description: "The bank's description, as imported (D-22)",
          }),
          importedPayee: z.string().nullable().meta({
            description:
              "The bank's payee text after cleanup, as imported (D-22)",
          }),
          payeeId: fieldChange(z.uuid(), 'payee'),
          categoryId: fieldChange(z.uuid(), 'category'),
          notes: fieldChange(z.string(), 'notes'),
        }),
      )
      .meta({
        description: 'The transactions that would change, newest first',
      }),
    evaluated: z.int().min(0).meta({
      description:
        'How many transactions this request went through, those that would not change included: at most 500, and fewer when the rules are slow',
    }),
    nextCursor: z.string().nullable().meta({
      description:
        'The cursor of the next page; null only when there is no transaction left. A page ends after 500 transactions or a few seconds too, so it can have fewer changes than the limit, or none, without being the last, and the last can be empty',
    }),
  })
  .meta({ id: 'RuleApplicationPreview' });

export type ApplicationPreview = z.infer<typeof applicationPreviewSchema>;

/**
 * One transaction that the rules would change, with what tells the user which
 * one it is: a list of ids could not be judged before it is confirmed.
 */
export type ApplicationChange = ApplicationPreview['changes'][number];

/** What a confirmation did. */
export const applicationResultSchema = z
  .object({
    updated: z.int().min(1).meta({ description: 'The transactions changed' }),
  })
  .meta({ id: 'RuleApplicationResult' });

export type ApplicationResult = z.infer<typeof applicationResultSchema>;
