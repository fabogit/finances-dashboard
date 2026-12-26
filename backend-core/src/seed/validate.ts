import type { RuleConditionField, RuleOperator } from '@prisma/client';
import { toNameKey } from '../common/name-key.js';
import { regularExpressionProblem } from '../modules/rules/regular-expression.js';
import type { SeedData } from './data.js';

/** Thrown when a profile builds data that breaks a rule of the data model. */
export class SeedValidationError extends Error {
  override name = 'SeedValidationError';

  constructor(readonly problems: readonly string[]) {
    super(
      `The seed data is not valid:\n${problems.map((p) => `- ${p}`).join('\n')}`,
    );
  }
}

/** Throws a `SeedValidationError` listing every problem of the data. */
export function assertValid(data: SeedData): void {
  const problems = validateSeedData(data);
  if (problems.length > 0) throw new SeedValidationError(problems);
}

const DAY_MS = 86_400_000;
const INT32_MAX = 2_147_483_647;

/** The operators each field accepts (D-93, rules-payees § Rules). */
const OPERATORS: Record<RuleConditionField, readonly RuleOperator[]> = {
  DESCRIPTION: [
    'IS',
    'IS_NOT',
    'CONTAINS',
    'DOES_NOT_CONTAIN',
    'STARTS_WITH',
    'ONE_OF',
    'NOT_ONE_OF',
    'MATCHES',
  ],
  IMPORTED_PAYEE: [
    'IS',
    'IS_NOT',
    'CONTAINS',
    'DOES_NOT_CONTAIN',
    'STARTS_WITH',
    'ONE_OF',
    'NOT_ONE_OF',
    'MATCHES',
  ],
  BANK_CATEGORY: [
    'IS',
    'IS_NOT',
    'CONTAINS',
    'DOES_NOT_CONTAIN',
    'STARTS_WITH',
    'ONE_OF',
    'NOT_ONE_OF',
    'MATCHES',
  ],
  PAYEE: ['IS', 'IS_NOT', 'ONE_OF', 'NOT_ONE_OF'],
  ACCOUNT: ['IS', 'IS_NOT', 'ONE_OF', 'NOT_ONE_OF'],
  AMOUNT: ['IS', 'IS_BETWEEN', 'GREATER_THAN', 'LESS_THAN'],
  AMOUNT_IN: ['IS', 'IS_BETWEEN', 'GREATER_THAN', 'LESS_THAN'],
  AMOUNT_OUT: ['IS', 'IS_BETWEEN', 'GREATER_THAN', 'LESS_THAN'],
  DATE: ['IS', 'BEFORE', 'AFTER'],
};

const TEXT_FIELDS: readonly RuleConditionField[] = [
  'DESCRIPTION',
  'IMPORTED_PAYEE',
  'BANK_CATEGORY',
];
const AMOUNT_FIELDS: readonly RuleConditionField[] = [
  'AMOUNT',
  'AMOUNT_IN',
  'AMOUNT_OUT',
];

const isUtcMidnight = (date: Date): boolean =>
  Number.isFinite(date.getTime()) && date.getTime() % DAY_MS === 0;

const isFirstOfMonth = (date: Date): boolean =>
  isUtcMidnight(date) && date.getUTCDate() === 1;

/**
 * Checks what the database does not: the rules that data-model.md leaves to
 * the modules (ranges, "exactly one of", the first day of a month, the goal's
 * `active*` columns, the shape of a transfer), the owner of every reference
 * (D-111), the key of every name (D-110) and the way dates are built (UTC,
 * DM-1), and also what the database would reject later and less clearly (a
 * duplicate unique key, a reference to a row that is not there). Returns one
 * line per problem, empty when the data is valid.
 */
export function validateSeedData(data: SeedData): string[] {
  const problems: string[] = [];
  const report = (table: string, id: string, message: string): void => {
    problems.push(`${table} ${id}: ${message}`);
  };

  // --- ids, owners, stamps ----------------------------------------------
  const tables: [
    string,
    { id: string; userId?: string; createdAt: Date; updatedAt: Date }[],
  ][] = [
    ['User', data.users],
    ['CategoryGroup', data.categoryGroups],
    ['Category', data.categories],
    ['Payee', data.payees],
    ['ImportTemplate', data.importTemplates],
    ['ImportTemplateCategoryMapping', data.importTemplateMappings],
    ['Account', data.accounts],
    ['Transaction', data.transactions],
    ['Rule', data.rules],
    ['RuleCondition', data.ruleConditions],
    ['RuleConditionReference', data.ruleConditionReferences],
    ['RuleAction', data.ruleActions],
    ['MonthlyBudget', data.monthlyBudgets],
    ['SavingsGoal', data.savingsGoals],
  ];
  const userIds = new Set(data.users.map((u) => u.id));
  const byTable = new Map<
    string,
    Map<string, { id: string; userId?: string }>
  >();
  for (const [name, rows] of tables) {
    const map = new Map<string, { id: string; userId?: string }>();
    for (const row of rows) {
      if (map.has(row.id)) report(name, row.id, 'the id is used twice');
      map.set(row.id, row);
      if (name !== 'User' && !userIds.has(row.userId ?? '')) {
        report(name, row.id, 'has no user, or a user that is not written');
      }
      if (
        Number.isNaN(row.createdAt.getTime()) ||
        Number.isNaN(row.updatedAt.getTime())
      ) {
        report(name, row.id, 'has no valid createdAt and updatedAt');
      }
    }
    byTable.set(name, map);
  }

  // --- references stay on the owner's rows (D-111) ------------------------
  type Owned = { id: string; userId: string };
  const references: [string, Owned[], string, string][] = [
    ['Category', data.categories, 'groupId', 'CategoryGroup'],
    ['Payee', data.payees, 'defaultCategoryId', 'Category'],
    ['Account', data.accounts, 'defaultImportTemplateId', 'ImportTemplate'],
    ['Transaction', data.transactions, 'accountId', 'Account'],
    ['Transaction', data.transactions, 'categoryId', 'Category'],
    ['Transaction', data.transactions, 'payeeId', 'Payee'],
    ['Transaction', data.transactions, 'transferId', 'Transaction'],
    [
      'ImportTemplateCategoryMapping',
      data.importTemplateMappings,
      'templateId',
      'ImportTemplate',
    ],
    [
      'ImportTemplateCategoryMapping',
      data.importTemplateMappings,
      'categoryId',
      'Category',
    ],
    ['RuleCondition', data.ruleConditions, 'ruleId', 'Rule'],
    [
      'RuleConditionReference',
      data.ruleConditionReferences,
      'conditionId',
      'RuleCondition',
    ],
    [
      'RuleConditionReference',
      data.ruleConditionReferences,
      'payeeId',
      'Payee',
    ],
    [
      'RuleConditionReference',
      data.ruleConditionReferences,
      'accountId',
      'Account',
    ],
    ['RuleAction', data.ruleActions, 'ruleId', 'Rule'],
    ['RuleAction', data.ruleActions, 'payeeId', 'Payee'],
    ['RuleAction', data.ruleActions, 'categoryId', 'Category'],
    ['RuleAction', data.ruleActions, 'accountId', 'Account'],
    ['MonthlyBudget', data.monthlyBudgets, 'categoryId', 'Category'],
    ['SavingsGoal', data.savingsGoals, 'accountId', 'Account'],
    ['SavingsGoal', data.savingsGoals, 'activeAccountId', 'Account'],
  ];
  for (const [table, rows, field, target] of references) {
    const targets = byTable.get(target)!;
    for (const row of rows) {
      const value = (row as unknown as Record<string, string | null>)[field];
      if (value === null || value === undefined) continue;
      const found = targets.get(value);
      if (!found) {
        report(
          table,
          row.id,
          `${field} points to a ${target} that is not written`,
        );
      } else if (found.userId !== row.userId) {
        report(
          table,
          row.id,
          `${field} points to a ${target} of another user (D-111)`,
        );
      }
    }
  }

  // --- unique constraints (the database would reject them mid-write) ------
  const unique = <T extends { id: string }>(
    table: string,
    label: string,
    rows: T[],
    keyOf: (row: T) => (string | null | undefined)[],
  ): void => {
    const seen = new Set<string>();
    for (const row of rows) {
      const parts = keyOf(row);
      if (parts.some((p) => p === null || p === undefined)) continue;
      const key = parts.join('\u0000');
      if (seen.has(key)) report(table, row.id, `breaks the unique ${label}`);
      seen.add(key);
    }
  };
  unique('CategoryGroup', '(userId, nameKey)', data.categoryGroups, (r) => [
    r.userId,
    r.nameKey,
  ]);
  unique('Category', '(userId, groupId, nameKey)', data.categories, (r) => [
    r.userId,
    r.groupId,
    r.nameKey,
  ]);
  unique('Category', '(userId, systemKey)', data.categories, (r) => [
    r.userId,
    r.systemKey,
  ]);
  unique('Account', '(userId, nameKey)', data.accounts, (r) => [
    r.userId,
    r.nameKey,
  ]);
  unique('Payee', '(userId, nameKey)', data.payees, (r) => [
    r.userId,
    r.nameKey,
  ]);
  unique('ImportTemplate', '(userId, nameKey)', data.importTemplates, (r) => [
    r.userId,
    r.nameKey,
  ]);
  unique(
    'ImportTemplateCategoryMapping',
    '(userId, templateId, bankCategory)',
    data.importTemplateMappings,
    (r) => [r.userId, r.templateId, r.bankCategory],
  );
  unique('Rule', '(userId, position)', data.rules, (r) => [
    r.userId,
    String(r.position),
  ]);
  unique(
    'RuleConditionReference',
    '(userId, conditionId, payeeId)',
    data.ruleConditionReferences,
    (r) => [r.userId, r.conditionId, r.payeeId],
  );
  unique(
    'RuleConditionReference',
    '(userId, conditionId, accountId)',
    data.ruleConditionReferences,
    (r) => [r.userId, r.conditionId, r.accountId],
  );
  unique('RuleAction', '(userId, ruleId, type)', data.ruleActions, (r) => [
    r.userId,
    r.ruleId,
    r.type,
  ]);
  unique(
    'MonthlyBudget',
    '(userId, categoryId, month)',
    data.monthlyBudgets,
    (r) => [r.userId, r.categoryId, r.month.toISOString()],
  );
  unique('SavingsGoal', '(userId, activeAccountId)', data.savingsGoals, (r) => [
    r.userId,
    r.activeAccountId,
  ]);
  unique('SavingsGoal', '(userId, activeNameKey)', data.savingsGoals, (r) => [
    r.userId,
    r.activeNameKey,
  ]);
  unique(
    'Transaction',
    '(userId, accountId, bankId)',
    data.transactions,
    (r) => [r.userId, r.accountId, r.bankId],
  );
  unique(
    'Transaction',
    '(userId, accountId, importHash)',
    data.transactions,
    (r) => [r.userId, r.accountId, r.importHash],
  );
  unique('Transaction', '(userId, transferId)', data.transactions, (r) => [
    r.userId,
    r.transferId,
  ]);

  // --- name keys (D-110) -------------------------------------------------
  const nameKeys: [string, { id: string; name: string; nameKey: string }[]][] =
    [
      ['CategoryGroup', data.categoryGroups],
      ['Category', data.categories],
      ['Payee', data.payees],
      ['ImportTemplate', data.importTemplates],
      ['Account', data.accounts],
      ['SavingsGoal', data.savingsGoals],
    ];
  for (const [table, rows] of nameKeys) {
    for (const row of rows) {
      if (row.name !== row.name.trim() || row.name === '') {
        report(
          table,
          row.id,
          `the name "${row.name}" has surrounding spaces or is empty`,
        );
      }
      if (row.nameKey !== toNameKey(row.name)) {
        report(
          table,
          row.id,
          `nameKey "${row.nameKey}" is not toNameKey("${row.name}") (D-110)`,
        );
      }
    }
  }

  // --- accounts and transactions -------------------------------------------
  const accounts = new Map(data.accounts.map((a) => [a.id, a]));
  const transactions = new Map(data.transactions.map((t) => [t.id, t]));
  const perAccount = new Map<string, typeof data.transactions>();
  for (const t of data.transactions) {
    const list = perAccount.get(t.accountId) ?? [];
    list.push(t);
    perAccount.set(t.accountId, list);
  }

  for (const account of data.accounts) {
    if (account.closedAt && !isUtcMidnight(account.closedAt)) {
      report('Account', account.id, 'closedAt is not a UTC calendar date');
    }
    const list = perAccount.get(account.id) ?? [];
    const starting = list.filter((t) => t.kind === 'STARTING_BALANCE');
    if (starting.length !== 1) {
      report(
        'Account',
        account.id,
        `has ${String(starting.length)} starting balances, not exactly one (BAL-5)`,
      );
    } else {
      for (const t of list) {
        if (t.date.getTime() < starting[0].date.getTime()) {
          report(
            'Transaction',
            t.id,
            'is dated before the starting balance of its account (BAL-6, D-114)',
          );
        }
      }
    }
    if (
      account.closedAt &&
      starting.length === 1 &&
      account.closedAt.getTime() < starting[0].date.getTime()
    ) {
      report(
        'Account',
        account.id,
        'is closed before its starting balance (BAL-6, BAL-16)',
      );
    }
    if (account.closedAt) {
      const balance = list.reduce((sum, t) => sum + t.amount, 0);
      if (balance !== 0) {
        report(
          'Account',
          account.id,
          `is closed with a balance of ${String(balance)}, not 0 (BAL-9)`,
        );
      }
      for (const t of list) {
        if (t.date.getTime() > account.closedAt.getTime()) {
          report(
            'Transaction',
            t.id,
            'is dated after the closing of its account (BAL-16)',
          );
        }
      }
    }
  }

  for (const t of data.transactions) {
    const account = accounts.get(t.accountId);
    if (!isUtcMidnight(t.date)) {
      report('Transaction', t.id, 'date is not a UTC calendar date (DM-1)');
    }
    if (t.time && (t.time.getTime() < 0 || t.time.getTime() >= DAY_MS)) {
      report(
        'Transaction',
        t.id,
        'time is not a time of day on 1970-01-01 UTC (DM-1)',
      );
    }
    if (!Number.isInteger(t.amount) || Math.abs(t.amount) > INT32_MAX) {
      report(
        'Transaction',
        t.id,
        `amount ${String(t.amount)} is not an integer number of cents within 32 bits (D-59)`,
      );
    }
    if (account && !account.isOnBudget && t.categoryId) {
      report(
        'Transaction',
        t.id,
        'has a category on an off-budget account (D-96)',
      );
    }
    if (t.kind !== 'TRANSFER' && t.transferId) {
      report('Transaction', t.id, 'has a transferId but is not a TRANSFER');
    }
    if (t.kind === 'STARTING_BALANCE' || t.kind === 'ADJUSTMENT') {
      if (t.categoryId || t.payeeId) {
        report(
          'Transaction',
          t.id,
          `${t.kind} has a category or a payee (D-69)`,
        );
      }
    }
    if (t.kind === 'TRANSFER') {
      const other = t.transferId ? transactions.get(t.transferId) : undefined;
      if (!other) {
        report(
          'Transaction',
          t.id,
          'is a TRANSFER without a counterpart (D-70)',
        );
        continue;
      }
      if (other.kind !== 'TRANSFER' || other.transferId !== t.id) {
        report(
          'Transaction',
          t.id,
          'its counterpart does not point back to it (D-70)',
        );
      }
      if (other.accountId === t.accountId) {
        report(
          'Transaction',
          t.id,
          'is a transfer to the same account (TRF-8)',
        );
      }
      if (other.amount !== -t.amount) {
        report(
          'Transaction',
          t.id,
          'its counterpart does not have the opposite amount (TRF-1)',
        );
      }
      if (t.payeeId)
        report('Transaction', t.id, 'a TRANSFER has no payee (D-72)');
      const otherAccount = accounts.get(other.accountId);
      const isBudgetCrossing =
        account &&
        otherAccount &&
        account.isOnBudget !== otherAccount.isOnBudget;
      if (t.categoryId && !(isBudgetCrossing && account.isOnBudget)) {
        report(
          'Transaction',
          t.id,
          'a TRANSFER has a category, but it is not the on-budget side of a transfer that crosses the boundary (D-25, TRF-2)',
        );
      }
    }
  }

  // --- rules (D-93, D-95) ---------------------------------------------------
  const conditionRefs = new Map<string, typeof data.ruleConditionReferences>();
  for (const ref of data.ruleConditionReferences) {
    const list = conditionRefs.get(ref.conditionId) ?? [];
    list.push(ref);
    conditionRefs.set(ref.conditionId, list);
    if (
      (ref.payeeId === null || ref.payeeId === undefined) ===
      (ref.accountId === null || ref.accountId === undefined)
    ) {
      report(
        'RuleConditionReference',
        ref.id,
        'must set exactly one of payeeId and accountId',
      );
    }
  }
  for (const c of data.ruleConditions) {
    const text = c.textValues;
    const refs = conditionRefs.get(c.id) ?? [];
    if (!OPERATORS[c.field].includes(c.operator)) {
      report(
        'RuleCondition',
        c.id,
        `the operator ${c.operator} is not valid for ${c.field} (D-93)`,
      );
    }
    const canTakeSeveral =
      c.operator === 'ONE_OF' || c.operator === 'NOT_ONE_OF';
    if (TEXT_FIELDS.includes(c.field)) {
      if (text.length === 0 || (!canTakeSeveral && text.length !== 1)) {
        report(
          'RuleCondition',
          c.id,
          'a text condition needs one value, or at least one for "one of"',
        );
      }
      if (
        c.amount != null ||
        c.amountTo != null ||
        c.date != null ||
        refs.length > 0
      ) {
        report('RuleCondition', c.id, 'a text condition uses only textValues');
      }
      if (c.operator === 'MATCHES') {
        for (const pattern of text) {
          const problem = regularExpressionProblem(pattern);
          if (problem) {
            report(
              'RuleCondition',
              c.id,
              `"${pattern}" is not a regular expression that the rules accept: ${problem} (RUL-9)`,
            );
          }
        }
      }
    } else if (c.field === 'PAYEE' || c.field === 'ACCOUNT') {
      if (
        text.length > 0 ||
        c.amount != null ||
        c.amountTo != null ||
        c.date != null
      ) {
        report(
          'RuleCondition',
          c.id,
          `a ${c.field} condition takes its values from references only`,
        );
      }
      for (const ref of refs) {
        const wanted = c.field === 'PAYEE' ? ref.payeeId : ref.accountId;
        if (wanted === null || wanted === undefined) {
          report(
            'RuleConditionReference',
            ref.id,
            `does not match the field ${c.field} of its condition`,
          );
        }
      }
      if (!canTakeSeveral && refs.length > 1) {
        report(
          'RuleCondition',
          c.id,
          `${c.operator} takes one reference at most`,
        );
      }
    } else if (AMOUNT_FIELDS.includes(c.field)) {
      if (c.amount == null)
        report('RuleCondition', c.id, 'an amount condition has no amount');
      if (
        c.operator === 'IS_BETWEEN'
          ? c.amountTo == null || (c.amount != null && c.amountTo < c.amount)
          : c.amountTo != null
      ) {
        report(
          'RuleCondition',
          c.id,
          'amountTo is set only for "is between", and not below amount',
        );
      }
      if (text.length > 0 || c.date != null || refs.length > 0) {
        report(
          'RuleCondition',
          c.id,
          'an amount condition uses only the amount columns',
        );
      }
    } else if (c.field === 'DATE') {
      if (!c.date || !isUtcMidnight(c.date)) {
        report(
          'RuleCondition',
          c.id,
          'a date condition needs a UTC calendar date',
        );
      }
      if (
        text.length > 0 ||
        c.amount != null ||
        c.amountTo != null ||
        refs.length > 0
      ) {
        report('RuleCondition', c.id, 'a date condition uses only the date');
      }
    }
  }
  for (const a of data.ruleActions) {
    const set = {
      SET_PAYEE: a.payeeId,
      SET_CATEGORY: a.categoryId,
      TRANSFER_TO: a.accountId,
      SET_NOTES: a.notes,
    };
    for (const [type, value] of Object.entries(set)) {
      const isSet = value !== null && value !== undefined;
      if ((type === a.type) !== isSet) {
        report(
          'RuleAction',
          a.id,
          `${a.type} must set exactly the column of its type (found ${type} ${isSet ? 'set' : 'empty'})`,
        );
      }
    }
  }

  // --- budgets, templates, goals --------------------------------------------
  for (const b of data.monthlyBudgets) {
    if (!isFirstOfMonth(b.month)) {
      report(
        'MonthlyBudget',
        b.id,
        'month is not the first day of a month (D-17)',
      );
    }
    const hasAmount = b.amount !== null && b.amount !== undefined;
    const hasPercent =
      b.percentOfIncome !== null && b.percentOfIncome !== undefined;
    if (hasAmount === hasPercent) {
      report(
        'MonthlyBudget',
        b.id,
        'must set exactly one of amount and percentOfIncome',
      );
    }
    if (hasAmount && (!Number.isInteger(b.amount) || b.amount! < 0)) {
      report(
        'MonthlyBudget',
        b.id,
        'amount must be zero or more cents (D-101)',
      );
    }
    if (
      hasPercent &&
      (!Number.isInteger(b.percentOfIncome) ||
        b.percentOfIncome! < 1 ||
        b.percentOfIncome! > 10_000)
    ) {
      report(
        'MonthlyBudget',
        b.id,
        'percentOfIncome must be from 1 to 10000 (D-101)',
      );
    }
  }
  for (const t of data.importTemplates) {
    const days = t.matchWindowDays ?? 7;
    if (!Number.isInteger(days) || days < 1 || days > 90) {
      report(
        'ImportTemplate',
        t.id,
        'matchWindowDays must be from 1 to 90 (D-88)',
      );
    }
  }
  for (const g of data.savingsGoals) {
    if (!Number.isInteger(g.targetAmount) || g.targetAmount <= 0) {
      report('SavingsGoal', g.id, 'targetAmount must be more than zero');
    }
    if (g.targetDate && !isUtcMidnight(g.targetDate)) {
      report('SavingsGoal', g.id, 'targetDate is not a UTC calendar date');
    }
    const isArchived = g.status === 'ARCHIVED';
    const expectedAccount = isArchived ? null : g.accountId;
    const expectedName = isArchived ? null : g.nameKey;
    if (
      (g.activeAccountId ?? null) !== expectedAccount ||
      (g.activeNameKey ?? null) !== expectedName
    ) {
      report(
        'SavingsGoal',
        g.id,
        'activeAccountId and activeNameKey must repeat accountId and nameKey, or be null when archived (D-107, D-110)',
      );
    }
  }

  return problems;
}
