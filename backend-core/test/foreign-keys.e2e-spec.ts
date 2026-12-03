import { PrismaClient } from '@prisma/client';
import {
  createAccount,
  createCategory,
  createGroup,
  createPayee,
  createTemplate,
  createTestPrisma,
  createUser,
  resetDatabase,
  sqlStateOf,
} from './support/database.js';

interface ForeignKey {
  table: string;
  columns: string[];
  target: string;
  targetColumns: string[];
  onDelete: string;
}

// Every reference between models and what deleting its target does, as
// data-model.md describes it (D-29, D-91, D-95, D-106, D-127). `userId -> User`
// cascades on every table: deleting a user deletes their rows.
const REFERENCES = [
  'Account.defaultImportTemplateId -> ImportTemplate RESTRICT',
  'Category.groupId -> CategoryGroup RESTRICT',
  'ImportTemplateCategoryMapping.categoryId -> Category CASCADE',
  'ImportTemplateCategoryMapping.templateId -> ImportTemplate CASCADE',
  'MonthlyBudget.categoryId -> Category CASCADE',
  'Payee.defaultCategoryId -> Category RESTRICT',
  'RuleAction.accountId -> Account CASCADE',
  'RuleAction.categoryId -> Category CASCADE',
  'RuleAction.payeeId -> Payee CASCADE',
  'RuleAction.ruleId -> Rule CASCADE',
  'RuleCondition.ruleId -> Rule CASCADE',
  'RuleConditionReference.accountId -> Account CASCADE',
  'RuleConditionReference.conditionId -> RuleCondition CASCADE',
  'RuleConditionReference.payeeId -> Payee CASCADE',
  'SavingsGoal.accountId -> Account RESTRICT',
  'SavingsGoal.activeAccountId -> Account RESTRICT',
  'Transaction.accountId -> Account RESTRICT',
  'Transaction.categoryId -> Category RESTRICT',
  'Transaction.payeeId -> Payee RESTRICT',
  'Transaction.transferId -> Transaction RESTRICT',
];

const ON_DELETE: Record<string, string> = {
  a: 'NO ACTION',
  r: 'RESTRICT',
  c: 'CASCADE',
  n: 'SET NULL',
  d: 'SET DEFAULT',
};

// References between models carry the owner (D-111, data-model invariant 18).
// The API side of DM-6, one isolation test per reference, comes with #108.
describe('Foreign keys (E2E, database)', () => {
  let prisma: PrismaClient;

  beforeAll(() => {
    prisma = createTestPrisma();
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.$disconnect();
  });

  const foreignKeys = () => prisma.$queryRaw<ForeignKey[]>`
    SELECT c.conrelid::regclass::text AS "table",
           c.confrelid::regclass::text AS "target",
           ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, i)
                 JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
                 ORDER BY k.i) AS "columns",
           ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY AS k(attnum, i)
                 JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum
                 ORDER BY k.i) AS "targetColumns",
           c.confdeltype::text AS "onDelete"
    FROM pg_constraint c
    WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace`;

  it('DM-6: a reference never points to another user row', async () => {
    const userA = await createUser(prisma);
    const userB = await createUser(prisma);
    const groceries = await createCategory(
      prisma,
      userB,
      await createGroup(prisma, userB, 'Food'),
      'Groceries',
    );
    const checking = await createAccount(prisma, userA, 'Checking');

    const crossUser = prisma.$executeRaw`
      INSERT INTO "Transaction" ("userId", "accountId", "kind", "date", "amount", "categoryId")
      VALUES (${userA}::uuid, ${checking}::uuid, 'REGULAR', DATE '2026-11-01', -500,
              ${groceries}::uuid)`;
    expect(await sqlStateOf(crossUser)).toBe('23503');

    await expect(
      prisma.category.delete({ where: { id: groceries } }),
    ).resolves.toBeDefined();
  });

  it('every table has a userId foreign key to User (D-18, D-58)', async () => {
    const tables = await prisma.$queryRaw<{ table: string }[]>`
      SELECT format('%I', tablename) AS "table" FROM pg_tables
      WHERE schemaname = 'public' AND tablename <> 'User'`;
    const owned = (await foreignKeys())
      .filter((fk) => fk.target === '"User"')
      .map((fk) => {
        expect(fk).toMatchObject({
          columns: ['userId'],
          targetColumns: ['id'],
        });
        return fk.table;
      });

    expect(tables.length).toBeGreaterThan(0);
    expect(owned.sort()).toEqual(tables.map((t) => t.table).sort());
  });

  it('every reference between models is composite, (userId, xId) -> X(userId, id) (D-111)', async () => {
    const references = (await foreignKeys()).filter(
      (fk) => fk.target !== '"User"',
    );

    expect(references.length).toBeGreaterThan(0);
    for (const fk of references) {
      expect(fk, `${fk.table}(${fk.columns.join(', ')})`).toMatchObject({
        columns: ['userId', expect.any(String)],
        targetColumns: ['userId', 'id'],
      });
    }
  });

  it('every reference has the deletion behaviour of the data model', async () => {
    const all = await foreignKeys();
    const unquote = (name: string) => name.replaceAll('"', '');
    const described = all
      .filter((fk) => fk.target !== '"User"')
      .map(
        (fk) =>
          `${unquote(fk.table)}.${fk.columns[1]} -> ${unquote(fk.target)} ${ON_DELETE[fk.onDelete]}`,
      );

    expect(described.sort()).toEqual(REFERENCES);
    for (const fk of all.filter((fk) => fk.target === '"User"')) {
      expect(ON_DELETE[fk.onDelete], fk.table).toBe('CASCADE');
    }
  });

  // A reference that must be cleared when its target is deleted cannot use
  // SetNull on a composite key, which would also set userId to null: the
  // foreign key restricts, and the flow clears the reference and deletes in one
  // database transaction (D-127).
  describe('clearing a reference before deleting its target (D-127)', () => {
    it('an import template used as an account default', async () => {
      const userId = await createUser(prisma);
      const templateId = await createTemplate(prisma, userId, 'Fineco');
      const accountId = await createAccount(prisma, userId, 'Checking');
      await prisma.account.update({
        where: { id: accountId },
        data: { defaultImportTemplateId: templateId },
      });

      expect(
        await sqlStateOf(
          prisma.importTemplate.delete({ where: { id: templateId } }),
        ),
      ).toBe('23503');

      await prisma.$transaction([
        prisma.account.updateMany({
          where: { userId, defaultImportTemplateId: templateId },
          data: { defaultImportTemplateId: null },
        }),
        prisma.importTemplate.delete({ where: { id: templateId } }),
      ]);
      const account = await prisma.account.findUniqueOrThrow({
        where: { id: accountId },
      });
      expect(account).toMatchObject({ userId, defaultImportTemplateId: null });
    });

    it('a payee of a transaction', async () => {
      const userId = await createUser(prisma);
      const payeeId = await createPayee(prisma, userId, 'Esselunga');
      const accountId = await createAccount(prisma, userId, 'Checking');
      const { id } = await prisma.transaction.create({
        data: {
          userId,
          accountId,
          payeeId,
          kind: 'REGULAR',
          date: new Date('2026-11-01'),
          amount: -4500,
        },
      });

      expect(
        await sqlStateOf(prisma.payee.delete({ where: { id: payeeId } })),
      ).toBe('23503');

      await prisma.$transaction([
        prisma.transaction.updateMany({
          where: { userId, payeeId },
          data: { payeeId: null },
        }),
        prisma.payee.delete({ where: { id: payeeId } }),
      ]);
      const transaction = await prisma.transaction.findUniqueOrThrow({
        where: { id },
      });
      expect(transaction).toMatchObject({ userId, payeeId: null });
    });

    it('a transfer pair: one side cannot go alone, both go together', async () => {
      const userId = await createUser(prisma);
      const checking = await createAccount(prisma, userId, 'Checking');
      const savings = await createAccount(prisma, userId, 'Savings');
      const date = new Date('2026-11-01');
      const [out, into] = await prisma.$transaction(async (tx) => {
        const a = await tx.transaction.create({
          data: {
            userId,
            accountId: checking,
            kind: 'TRANSFER',
            date,
            amount: -20000,
          },
        });
        const b = await tx.transaction.create({
          data: {
            userId,
            accountId: savings,
            kind: 'TRANSFER',
            date,
            amount: 20000,
            transferId: a.id,
          },
        });
        await tx.transaction.update({
          where: { id: a.id },
          data: { transferId: b.id },
        });
        return [a.id, b.id];
      });

      expect(
        await sqlStateOf(prisma.transaction.delete({ where: { id: out } })),
      ).toBe('23503');

      const { count } = await prisma.transaction.deleteMany({
        where: { id: { in: [out, into] } },
      });
      expect(count).toBe(2);
    });
  });
});
