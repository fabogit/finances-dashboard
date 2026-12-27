import { Prisma, PrismaClient } from '@prisma/client';
import { toNameKey } from '../../src/common/name-key.js';
import {
  createAccount,
  createCategory,
  createGroup,
  createPayee,
  createTemplate,
} from './database.js';

/** Every model that belongs to a user: all of them except `User` itself. */
export type OwnedModel = Exclude<Prisma.ModelName, 'User'>;

/** The name of a model's delegate on the client: `Account` → `account`. */
export type OwnedDelegate = Uncapitalize<OwnedModel>;

/**
 * Builds, with the unscoped test client, the rows a new row of the model needs
 * (its account, its group, its rule…) for `userId`, and returns that row's data,
 * `userId` included, or a promise of it when it creates rows first. Each call
 * returns data that does not collide with an earlier call's on any unique
 * constraint.
 */
type RowBuilder<M extends OwnedDelegate> = (
  db: PrismaClient,
  userId: string,
) =>
  | Prisma.Args<PrismaClient[M], 'createMany'>['data']
  | Promise<Prisma.Args<PrismaClient[M], 'createMany'>['data']>;

let sequence = 0;
/** A name no earlier row of the run has used. */
const unique = (prefix: string) => `${prefix} ${++sequence}`;

const named = (prefix: string) => {
  const name = unique(prefix);
  return { name, nameKey: toNameKey(name) };
};

const createRule = async (db: PrismaClient, userId: string) =>
  db.rule.create({
    data: { userId, position: ++sequence, conditionsOp: 'ALL' },
  });

const createCategoryOf = async (db: PrismaClient, userId: string) =>
  createCategory(
    db,
    userId,
    await createGroup(db, userId, unique('Group')),
    unique('Category'),
  );

/**
 * One builder per model that belongs to a user. `satisfies` makes `tsc` fail
 * when a model is added to the schema without a builder, and the isolation test
 * checks the keys against `Prisma.ModelName`, so no model escapes it (D-130).
 */
export const ROWS = {
  account: (_db, userId) => ({
    userId,
    ...named('Account'),
    type: 'CHECKING',
    isOnBudget: true,
    currency: 'EUR',
  }),
  transaction: async (db, userId) => ({
    userId,
    accountId: await createAccount(db, userId, unique('Account')),
    kind: 'REGULAR',
    date: new Date('2026-11-01'),
    amount: -4500,
  }),
  categoryGroup: (_db, userId) => ({
    userId,
    ...named('Group'),
    isIncome: false,
  }),
  category: async (db, userId) => ({
    userId,
    groupId: await createGroup(db, userId, unique('Group')),
    ...named('Category'),
  }),
  payee: (_db, userId) => ({ userId, ...named('Payee') }),
  importTemplate: (_db, userId) => ({
    userId,
    ...named('Template'),
    columns: {
      hasHeader: true,
      fields: { date: 'Data', description: 'Descrizione', amount: 'Importo' },
    },
    dateFormat: 'DD/MM/YYYY',
    decimalSeparator: ',',
    signConvention: 'SIGNED',
  }),
  importTemplateCategoryMapping: async (db, userId) => ({
    userId,
    templateId: await createTemplate(db, userId, unique('Template')),
    bankCategory: unique('Spesa'),
    categoryId: await createCategoryOf(db, userId),
  }),
  rule: (_db, userId) => ({
    userId,
    position: ++sequence,
    conditionsOp: 'ANY',
  }),
  ruleCondition: async (db, userId) => ({
    userId,
    ruleId: (await createRule(db, userId)).id,
    field: 'DESCRIPTION',
    operator: 'CONTAINS',
    textValues: ['coop'],
  }),
  ruleConditionReference: async (db, userId) => {
    const rule = await createRule(db, userId);
    const condition = await db.ruleCondition.create({
      data: { userId, ruleId: rule.id, field: 'PAYEE', operator: 'IS' },
    });
    return {
      userId,
      conditionId: condition.id,
      payeeId: await createPayee(db, userId, unique('Payee')),
    };
  },
  ruleAction: async (db, userId) => ({
    userId,
    ruleId: (await createRule(db, userId)).id,
    type: 'SET_NOTES',
    notes: 'Groceries',
  }),
  monthlyBudget: async (db, userId) => ({
    userId,
    categoryId: await createCategoryOf(db, userId),
    month: new Date('2026-11-01'),
    amount: 30000,
  }),
  savingsGoal: async (db, userId) => {
    const accountId = await createAccount(db, userId, unique('Savings'));
    const { name, nameKey } = named('Goal');
    return {
      userId,
      name,
      nameKey,
      targetAmount: 100000,
      accountId,
      activeAccountId: accountId,
      activeNameKey: nameKey,
    };
  },
} satisfies { [M in OwnedDelegate]: RowBuilder<M> };
