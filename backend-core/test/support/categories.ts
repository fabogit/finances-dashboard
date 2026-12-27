import { Prisma, PrismaClient } from '@prisma/client';
import request from 'supertest';
import { toDbDate } from '../../src/common/calendar-date.js';
import { toNameKey } from '../../src/common/name-key.js';
import { asUser, FIXED_USER_ID, LedgerApp } from './ledger.js';
import { LOCK_WAIT_TIMEOUT_MS } from './locks.js';

/*
 * The data of other areas that the examples of the categories flow need:
 * transactions with a category, payees with a default category, rules,
 * template mappings and monthly budgets. Each is written through the scoped
 * client as the given user (the fixed user by default), so that these tests
 * need no other module.
 */

/** Opens an on-budget checking account through the API (#91); answers its id. */
export async function openAccount(
  ledger: LedgerApp,
  name = 'Checking',
): Promise<string> {
  const res = await request(ledger.server)
    .post('/api/v1/accounts')
    .send({
      name,
      type: 'CHECKING',
      isOnBudget: true,
      startingBalance: { amount: 100000, date: '2026-01-01' },
    })
    .expect(201);
  return (res.body as { id: string }).id;
}

/** Writes `count` regular transactions with the category; answers their ids. */
export function writeTransactions(
  ledger: LedgerApp,
  input: {
    accountId: string;
    categoryId: string | null;
    count: number;
    amount?: number;
    date?: string;
  },
  userId: string = FIXED_USER_ID,
): Promise<string[]> {
  return asUser(ledger, userId, async (prisma) => {
    const rows = await prisma.transaction.createManyAndReturn({
      data: Array.from({ length: input.count }, () => ({
        userId,
        accountId: input.accountId,
        kind: 'REGULAR' as const,
        date: toDbDate(input.date ?? '2026-11-05'),
        amount: input.amount ?? -2500,
        categoryId: input.categoryId,
      })),
      select: { id: true },
    });
    return rows.map((row) => row.id);
  });
}

/** Writes payees named `${prefix} 1…count` with the default category. */
export function writePayees(
  ledger: LedgerApp,
  input: { prefix: string; count: number; defaultCategoryId: string },
  userId: string = FIXED_USER_ID,
): Promise<string[]> {
  return asUser(ledger, userId, async (prisma) => {
    const rows = await prisma.payee.createManyAndReturn({
      data: Array.from({ length: input.count }, (_, i) => {
        const name = `${input.prefix} ${i + 1}`;
        return {
          userId,
          name,
          nameKey: toNameKey(name),
          defaultCategoryId: input.defaultCategoryId,
        };
      }),
      select: { id: true },
    });
    return rows.map((row) => row.id);
  });
}

/**
 * Writes a rule whose action sets the category, with a `SET_NOTES` action too
 * when `withNotes`: the rule, then its actions, in one database transaction,
 * never nested (D-130). Answers the rule's id.
 */
export function writeRuleSettingCategory(
  ledger: LedgerApp,
  categoryId: string,
  options: { withNotes?: boolean } = {},
  userId: string = FIXED_USER_ID,
): Promise<string> {
  return asUser(ledger, userId, (prisma) =>
    prisma.$transaction(async (tx) => {
      const last = await tx.rule.aggregate({ _max: { position: true } });
      const rule = await tx.rule.create({
        data: {
          userId,
          position: (last._max.position ?? 0) + 1,
          conditionsOp: 'ALL',
        },
      });
      await tx.ruleAction.create({
        data: { userId, ruleId: rule.id, type: 'SET_CATEGORY', categoryId },
      });
      if (options.withNotes) {
        await tx.ruleAction.create({
          data: { userId, ruleId: rule.id, type: 'SET_NOTES', notes: 'Dinner' },
        });
      }
      return rule.id;
    }),
  );
}

/**
 * Writes an import template that maps each bank category to a category of
 * the user (D-95); answers its id.
 */
export function writeTemplate(
  ledger: LedgerApp,
  name: string,
  mappings: Record<string, string>,
  userId: string = FIXED_USER_ID,
): Promise<string> {
  return asUser(ledger, userId, (prisma) =>
    prisma.$transaction(async (tx) => {
      const template = await tx.importTemplate.create({
        data: {
          userId,
          name,
          nameKey: toNameKey(name),
          delimiter: ';',
          columns: {
            hasHeader: true,
            fields: {
              date: 'Data',
              description: 'Descrizione',
              amount: 'Importo',
              bankCategory: 'Categoria',
            },
          },
          dateFormat: 'DD/MM/YYYY',
          decimalSeparator: ',',
          signConvention: 'SIGNED',
        },
      });
      await tx.importTemplateCategoryMapping.createMany({
        data: Object.entries(mappings).map(([bankCategory, categoryId]) => ({
          userId,
          templateId: template.id,
          bankCategory,
          categoryId,
        })),
      });
      return template.id;
    }),
  );
}

/** Writes a fixed monthly budget for each month (`YYYY-MM-01`). */
export function writeBudgets(
  ledger: LedgerApp,
  categoryId: string,
  months: string[],
  amount = 30000,
  userId: string = FIXED_USER_ID,
): Promise<string[]> {
  return asUser(ledger, userId, async (prisma) => {
    const rows = await prisma.monthlyBudget.createManyAndReturn({
      data: months.map((month) => ({
        userId,
        categoryId,
        month: toDbDate(month),
        amount,
      })),
      select: { id: true },
    });
    return rows.map((row) => row.id);
  });
}

/** The first day of each of the twelve months of 2026. */
export const MONTHS_2026 = Array.from(
  { length: 12 },
  (_, i) => `2026-${String(i + 1).padStart(2, '0')}-01`,
);

/** What points to a category, read with the unscoped client of the test. */
export interface References {
  transactions: number;
  monthlyBudgets: number;
  payees: number;
  ruleActions: number;
  templateMappings: number;
}

export async function referencesTo(
  db: PrismaClient,
  categoryId: string,
): Promise<References> {
  const [transactions, monthlyBudgets, payees, ruleActions, templateMappings] =
    await Promise.all([
      db.transaction.count({ where: { categoryId } }),
      db.monthlyBudget.count({ where: { categoryId } }),
      db.payee.count({ where: { defaultCategoryId: categoryId } }),
      db.ruleAction.count({ where: { categoryId } }),
      db.importTemplateCategoryMapping.count({ where: { categoryId } }),
    ]);
  return {
    transactions,
    monthlyBudgets,
    payees,
    ruleActions,
    templateMappings,
  };
}

/**
 * Runs `write` in a database transaction of the test and keeps it open, not
 * committed, while `during` runs; then commits it. The write that a request
 * recording a transaction, or a rule (#79), could make at the same moment as a
 * deletion: its foreign key holds a `FOR KEY SHARE` lock on the category it
 * points to until it commits, which a deletion that locks the category waits
 * for.
 */
export async function holdUncommittedWrite(
  db: PrismaClient,
  write: (tx: Prisma.TransactionClient) => Promise<unknown>,
  during: () => Promise<void>,
): Promise<void> {
  await db.$transaction(
    async (tx) => {
      await write(tx);
      await during();
    },
    { timeout: LOCK_WAIT_TIMEOUT_MS * 2 },
  );
}
