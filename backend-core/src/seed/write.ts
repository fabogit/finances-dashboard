import { Prisma, type PrismaClient } from '@prisma/client';
import type { SeedData, TransactionRow } from './data.js';

/** The database already has a user: the generator writes into an empty one only (D-131). */
export class SeedDatabaseNotEmptyError extends Error {
  override name = 'SeedDatabaseNotEmptyError';

  constructor() {
    super(
      'The database already has a user, and the seed writes into an empty database only. ' +
        'Run `pnpm run prisma:reset` to empty it (it erases every row), then seed again.',
    );
  }
}

/** The tables are not there: the schema has not been applied. */
export class SeedSchemaMissingError extends Error {
  override name = 'SeedSchemaMissingError';

  constructor() {
    super(
      'The database has no tables: apply the schema first, by starting the stack ' +
        '(`pnpm run docker:up`) or with `pnpm run prisma:push`, then seed again.',
    );
  }
}

/**
 * How many rows go in one `createMany`. PostgreSQL takes at most 65,535
 * parameters in a statement and the widest table, `Transaction`, has 17
 * columns, so 1,000 rows (17,000 parameters) stays well inside.
 */
export const INSERT_CHUNK_SIZE = 1_000;

/**
 * How long the transaction that writes a profile may last, in milliseconds:
 * far more than the seconds the largest profile takes, so that a slow machine
 * does not abort it half way (the default of Prisma is five seconds).
 */
export const WRITE_TIMEOUT_MS = 120_000;

/** Splits rows into chunks of at most `size`. */
export function chunkRows<T>(rows: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < rows.length; i += size) {
    chunks.push(rows.slice(i, i + size));
  }
  return chunks;
}

/**
 * Splits transactions into chunks of about `size`, never between the two sides
 * of a transfer: they point to each other, so they go in the same statement
 * (the builder writes them next to each other).
 */
export function chunkTransactions(
  rows: readonly TransactionRow[],
  size: number,
): TransactionRow[][] {
  const chunks: TransactionRow[][] = [];
  let current: TransactionRow[] = [];
  rows.forEach((row, i) => {
    current.push(row);
    const next = rows[i + 1];
    const isSplittingPair =
      row.transferId !== null &&
      next !== undefined &&
      next.id === row.transferId &&
      next.transferId === row.id;
    if (current.length >= size && !isSplittingPair) {
      chunks.push(current);
      current = [];
    }
  });
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/** How many rows of each table were written. */
export type WriteSummary = Record<keyof SeedData, number>;

/** A table that does not exist: the code of Prisma and the SQLSTATE behind it. */
const MISSING_TABLE = { PRISMA: 'P2021', SQLSTATE: '42P01' } as const;

/** Whether the error is the database saying that a table does not exist. */
function isMissingTable(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (error.code === MISSING_TABLE.PRISMA) return true;
  const cause = (
    error.meta?.driverAdapterError as { cause?: { originalCode?: string } }
  )?.cause;
  return cause?.originalCode === MISSING_TABLE.SQLSTATE;
}

/**
 * Writes the rows in one database transaction, in the order of their
 * references, with the ids, the owners and the timestamps they already carry
 * and no nested `connect` (D-111): either everything is there afterwards or
 * nothing is. Refuses a database that already has a user, and says so in
 * words (D-131). The two sides of a transfer, which point to each other, go in
 * one statement.
 */
export async function writeSeed(
  prisma: PrismaClient,
  data: SeedData,
): Promise<WriteSummary> {
  try {
    return await prisma.$transaction(
      async (tx) => {
        if ((await tx.user.count()) > 0) throw new SeedDatabaseNotEmptyError();
        const write = async <T>(
          rows: readonly T[],
          insert: (chunk: T[]) => Promise<unknown>,
        ) => {
          for (const chunk of chunkRows(rows, INSERT_CHUNK_SIZE)) {
            await insert(chunk);
          }
        };
        await write(data.users, (d) => tx.user.createMany({ data: d }));
        await write(data.categoryGroups, (d) =>
          tx.categoryGroup.createMany({ data: d }),
        );
        await write(data.categories, (d) =>
          tx.category.createMany({ data: d }),
        );
        await write(data.importTemplates, (d) =>
          tx.importTemplate.createMany({ data: d }),
        );
        await write(data.importTemplateMappings, (d) =>
          tx.importTemplateCategoryMapping.createMany({ data: d }),
        );
        await write(data.payees, (d) => tx.payee.createMany({ data: d }));
        await write(data.accounts, (d) => tx.account.createMany({ data: d }));
        for (const chunk of chunkTransactions(
          data.transactions,
          INSERT_CHUNK_SIZE,
        )) {
          await tx.transaction.createMany({ data: chunk });
        }
        await write(data.rules, (d) => tx.rule.createMany({ data: d }));
        await write(data.ruleConditions, (d) =>
          tx.ruleCondition.createMany({ data: d }),
        );
        await write(data.ruleConditionReferences, (d) =>
          tx.ruleConditionReference.createMany({ data: d }),
        );
        await write(data.ruleActions, (d) =>
          tx.ruleAction.createMany({ data: d }),
        );
        await write(data.monthlyBudgets, (d) =>
          tx.monthlyBudget.createMany({ data: d }),
        );
        await write(data.savingsGoals, (d) =>
          tx.savingsGoal.createMany({ data: d }),
        );
        return Object.fromEntries(
          (Object.keys(data) as (keyof SeedData)[]).map((table) => [
            table,
            data[table].length,
          ]),
        ) as WriteSummary;
      },
      { timeout: WRITE_TIMEOUT_MS, maxWait: 10_000 },
    );
  } catch (error) {
    if (isMissingTable(error)) throw new SeedSchemaMissingError();
    throw error;
  }
}
