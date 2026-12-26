import { z } from 'zod';
import { calendarDateSchema } from '../../../common/calendar-date.js';
import { centsSchema } from '../../../common/money.schema.js';
import { transactionKindSchema } from './transaction-fields.js';

/** A transaction (data model § Transaction). */
export const transactionResponseSchema = z
  .object({
    id: z.uuid(),
    accountId: z.uuid(),
    kind: transactionKindSchema,
    date: calendarDateSchema,
    time: z.string().nullable().meta({
      description: 'Local time, HH:MM:SS, when the bank file gives one (D-30)',
      example: '00:30:00',
    }),
    amount: centsSchema,
    categoryId: z.uuid().nullable().meta({
      description:
        'null when uncategorised (D-28), or when the transaction may not have a category (D-69)',
    }),
    payeeId: z
      .uuid()
      .nullable()
      .meta({ description: 'null when it has no payee' }),
    notes: z
      .string()
      .nullable()
      .meta({ description: 'Free text; null when it has none' }),
    transferId: z.uuid().nullable().meta({
      description: 'The other side of a transfer (D-70)',
    }),
    transferAccountId: z.uuid().nullable().meta({
      description: 'The account of the other side of a transfer',
    }),
    description: z.string().nullable().meta({
      description: "The bank's description, as imported (D-22)",
    }),
    importedPayee: z.string().nullable().meta({
      description: "The bank's payee text after cleanup, as imported (D-22)",
    }),
    bankCategory: z.string().nullable().meta({
      description:
        "The bank's category, as the bank writes it; not a category of the user",
      example: 'Spesa',
    }),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'Transaction' });

export type TransactionResponse = z.infer<typeof transactionResponseSchema>;

/** A page of a search, newest first (D-40). */
export const searchPageSchema = z
  .object({
    items: z.array(transactionResponseSchema),
    nextCursor: z.string().nullable().meta({
      description:
        'The cursor of the next page, to send with the same filters; null on the last page',
    }),
  })
  .meta({ id: 'TransactionSearchPage' });

export type SearchPage = z.infer<typeof searchPageSchema>;

/** The two sides of a transfer; `from` is the side with the negative amount. */
export const transferPairSchema = z
  .object({
    from: transactionResponseSchema,
    to: transactionResponseSchema,
  })
  .meta({ id: 'TransferPair' });

export type TransferPair = z.infer<typeof transferPairSchema>;
