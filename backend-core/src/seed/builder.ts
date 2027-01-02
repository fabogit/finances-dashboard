import { GoalStatus, TransactionKind, Prisma } from '@prisma/client';
import type { ImportColumns } from '../modules/import-templates/import-columns.js';
import { importHasher } from '../modules/imports/import-hash.js';
import type {
  AccountType,
  ExpenseType,
  RuleActionType,
  RuleConditionField,
  RuleConditionsOp,
  RuleOperator,
  SignConvention,
} from '@prisma/client';
import { BOOTSTRAP_CATEGORY_GROUPS } from '../common/bootstrap-categories.js';
import { toNameKey } from '../common/name-key.js';
import { emptySeedData, type SeedData } from './data.js';
import { SEED_CURRENCY } from './constants.js';
import { toIsoDate, toIsoTime } from './dates.js';
import { deriveId } from './ids.js';

/** What the builder needs to know about one user. */
export interface UserBuilderOptions {
  userId: string;
  /** IANA name; decides "today" for this user (D-30). */
  timeZone: string;
  /** `createdAt` and `updatedAt` of every row: the same for the whole run, so two runs are identical (D-132). */
  stamp: Date;
}

export interface AccountSpec {
  name: string;
  type: AccountType;
  isOnBudget: boolean;
  institution?: string;
  defaultImportTemplateId?: string;
  closedAt?: Date;
}

export interface TransactionSpec {
  accountId: string;
  kind?: TransactionKind;
  date: Date;
  amount: number;
  time?: Date;
  categoryId?: string;
  payeeId?: string;
  notes?: string;
  description?: string;
  importedPayee?: string;
  bankCategory?: string;
  bankId?: string;
  importHash?: string;
}

export interface TransferSpec {
  from: string;
  to: string;
  /** Positive: it leaves `from` and enters `to`. */
  amount: number;
  date: Date;
  /** The date of the side on `to`, when it differs (TRF-4). */
  toDate?: Date;
  /**
   * A category on a side of a transfer that crosses the on/off-budget
   * boundary: only on the side of the on-budget account (TRF-2, TRF-6).
   */
  fromCategoryId?: string;
  toCategoryId?: string;
  notes?: string;
}

export interface ConditionSpec {
  field: RuleConditionField;
  operator: RuleOperator;
  textValues?: string[];
  amount?: number;
  amountTo?: number;
  date?: Date;
  /** For PAYEE: one reference row per payee. */
  payeeIds?: string[];
  /** For ACCOUNT: one reference row per account. */
  accountIds?: string[];
}

export interface ActionSpec {
  type: RuleActionType;
  payeeId?: string;
  categoryId?: string;
  accountId?: string;
  notes?: string;
}

export interface RuleSpec {
  conditionsOp: RuleConditionsOp;
  conditions: ConditionSpec[];
  actions: ActionSpec[];
}

export interface TemplateSpec {
  name: string;
  /** Only for a file without a header row. */
  startRow?: number;
  delimiter: string | null;
  columns: ImportColumns;
  dateFormat: string;
  decimalSeparator: string;
  signConvention: SignConvention;
  bookedValue?: string;
  matchWindowDays?: number;
  header?: string[];
  payeePrefixes?: string[];
  genericTexts?: string[];
}

export interface GoalSpec {
  name: string;
  targetAmount: number;
  targetDate?: Date;
  accountId: string;
  status?: GoalStatus;
}

/** How a user's bootstrap categories are deformed (CAT-8). */
export interface BootstrapOptions {
  /** `systemKey` → the name the user gave the category: the key stays. */
  rename?: Readonly<Record<string, string>>;
  /** `systemKey`s of categories the user deleted: they are not created. */
  omit?: readonly string[];
}

/** The ids of what the bootstrap created. */
export interface BootstrapResult {
  /** Group name (as in the list) → id. */
  groups: Map<string, string>;
  /** `systemKey` → id. */
  categories: Map<string, string>;
}

/**
 * The id of a bootstrap category by `systemKey`. A key that was never created
 * (a typo, or a category a profile deleted) throws: a silent `undefined` would
 * become a row with no category, which no validation can tell from a choice.
 */
export function categoryLookup(
  categories: ReadonlyMap<string, string>,
): (systemKey: string) => string {
  return (systemKey) => {
    const id = categories.get(systemKey);
    if (id === undefined) {
      throw new Error(`No bootstrap category with the key ${systemKey}`);
    }
    return id;
  };
}

/**
 * Collects the rows of one user, with ids derived from the user (D-132): the
 * single place where `nameKey` is computed (D-110), every row gets its
 * `userId` (D-111), and every reference is a scalar id. A profile calls its
 * methods in a fixed order, so ids and rows never depend on anything else.
 */
export class UserBuilder {
  private readonly data: SeedData = emptySeedData();
  private readonly usedKeys = new Set<string>();
  private readonly transactionCounters = new Map<string, number>();
  /** One for each account, as if its rows came from one file. */
  private readonly importHashers = new Map<
    string,
    ReturnType<typeof importHasher>
  >();
  private rulePosition = 0;

  constructor(private readonly options: UserBuilderOptions) {}

  get userId(): string {
    return this.options.userId;
  }

  /** The rows collected so far. */
  build(): SeedData {
    return this.data;
  }

  private idFor(table: Prisma.ModelName, key: string): string {
    const full = `${table}/${key}`;
    if (this.usedKeys.has(full)) {
      throw new Error(`Seed key used twice: ${full}`);
    }
    this.usedKeys.add(full);
    return deriveId(this.options.userId, table, key);
  }

  private stamps() {
    return { createdAt: this.options.stamp, updatedAt: this.options.stamp };
  }

  /** The `User` row. */
  user(): string {
    this.data.users.push({
      id: this.options.userId,
      timeZone: this.options.timeZone,
      ...this.stamps(),
    });
    return this.options.userId;
  }

  group(name: string, isIncome: boolean): string {
    const nameKey = toNameKey(name);
    const id = this.idFor(Prisma.ModelName.CategoryGroup, nameKey);
    this.data.categoryGroups.push({
      id,
      userId: this.userId,
      name,
      nameKey,
      isIncome,
      ...this.stamps(),
    });
    return id;
  }

  category(
    groupId: string,
    groupKey: string,
    name: string,
    extra: { systemKey?: string; expenseType?: ExpenseType } = {},
  ): string {
    const nameKey = toNameKey(name);
    const id = this.idFor(Prisma.ModelName.Category, `${groupKey}/${nameKey}`);
    this.data.categories.push({
      id,
      userId: this.userId,
      groupId,
      name,
      nameKey,
      expenseType: extra.expenseType ?? null,
      systemKey: extra.systemKey ?? null,
      ...this.stamps(),
    });
    return id;
  }

  /**
   * A category the user made in a group that already exists, with no
   * `systemKey` (CAT-8: only the bootstrap ones have one).
   */
  userCategory(
    groupName: string,
    name: string,
    expenseType?: ExpenseType,
  ): string {
    const groupKey = toNameKey(groupName);
    const group = this.data.categoryGroups.find((g) => g.nameKey === groupKey);
    if (!group) throw new Error(`No category group named ${groupName}`);
    return this.category(group.id, groupKey, name, { expenseType });
  }

  /**
   * Creates the groups and categories of the bootstrap, each with its
   * `systemKey` (D-28, D-134): the same list the application can use for a new
   * user. A renamed category keeps its key; an omitted one is not created.
   */
  bootstrapCategories(options: BootstrapOptions = {}): BootstrapResult {
    const groups = new Map<string, string>();
    const categories = new Map<string, string>();
    const omitted = new Set(options.omit ?? []);
    for (const group of BOOTSTRAP_CATEGORY_GROUPS) {
      const groupId = this.group(group.name, group.isIncome);
      groups.set(group.name, groupId);
      const groupKey = toNameKey(group.name);
      for (const category of group.categories) {
        if (omitted.has(category.systemKey)) continue;
        const name = options.rename?.[category.systemKey] ?? category.name;
        categories.set(
          category.systemKey,
          this.category(groupId, groupKey, name, {
            systemKey: category.systemKey,
            expenseType: category.expenseType,
          }),
        );
      }
    }
    return { groups, categories };
  }

  payee(name: string, defaultCategoryId?: string): string {
    const nameKey = toNameKey(name);
    const id = this.idFor(Prisma.ModelName.Payee, nameKey);
    this.data.payees.push({
      id,
      userId: this.userId,
      name,
      nameKey,
      defaultCategoryId: defaultCategoryId ?? null,
      ...this.stamps(),
    });
    return id;
  }

  template(spec: TemplateSpec): string {
    const nameKey = toNameKey(spec.name);
    const id = this.idFor(Prisma.ModelName.ImportTemplate, nameKey);
    this.data.importTemplates.push({
      id,
      userId: this.userId,
      name: spec.name,
      nameKey,
      startRow: spec.startRow ?? null,
      delimiter: spec.delimiter,
      columns: spec.columns,
      dateFormat: spec.dateFormat,
      decimalSeparator: spec.decimalSeparator,
      signConvention: spec.signConvention,
      bookedValue: spec.bookedValue ?? null,
      matchWindowDays: spec.matchWindowDays ?? 7,
      header: spec.header ?? [],
      payeePrefixes: spec.payeePrefixes ?? [],
      genericTexts: spec.genericTexts ?? [],
      ...this.stamps(),
    });
    return id;
  }

  mapping(
    templateId: string,
    bankCategory: string,
    categoryId: string,
  ): string {
    const id = this.idFor(
      Prisma.ModelName.ImportTemplateCategoryMapping,
      `${templateId}/${bankCategory}`,
    );
    this.data.importTemplateMappings.push({
      id,
      userId: this.userId,
      templateId,
      bankCategory,
      categoryId,
      ...this.stamps(),
    });
    return id;
  }

  account(spec: AccountSpec): string {
    const nameKey = toNameKey(spec.name);
    const id = this.idFor(Prisma.ModelName.Account, nameKey);
    this.data.accounts.push({
      id,
      userId: this.userId,
      name: spec.name,
      nameKey,
      type: spec.type,
      isOnBudget: spec.isOnBudget,
      currency: SEED_CURRENCY,
      institution: spec.institution ?? null,
      defaultImportTemplateId: spec.defaultImportTemplateId ?? null,
      closedAt: spec.closedAt ?? null,
      ...this.stamps(),
    });
    return id;
  }

  /** One transaction; its id follows the account and the order of creation. */
  transaction(spec: TransactionSpec): string {
    const n = (this.transactionCounters.get(spec.accountId) ?? 0) + 1;
    this.transactionCounters.set(spec.accountId, n);
    return this.pushTransaction(spec, `${spec.accountId}/${String(n)}`, null);
  }

  /**
   * A transaction that came from a bank file: it has the exact hash that the
   * import gives to its row (D-86), so a file that repeats the row finds it
   * already imported (IMP-8), and the import never offers it as a candidate
   * for a manual entry (IMP-22, D-88). The identical rows of an account are
   * numbered in the order of creation, as those of one file are (IMP-9).
   */
  imported(
    spec: Omit<TransactionSpec, 'importHash' | 'description'> & {
      description: string;
    },
  ): string {
    const { accountId, date, time, amount, description } = spec;
    const hashOf = this.importHashers.get(accountId) ?? importHasher();
    this.importHashers.set(accountId, hashOf);
    return this.transaction({
      ...spec,
      importHash: hashOf({
        date: toIsoDate(date),
        time: time ? toIsoTime(time) : null,
        amount,
        description,
      }),
    });
  }

  private pushTransaction(
    spec: TransactionSpec,
    key: string,
    transferId: string | null,
  ): string {
    const id = this.idFor(Prisma.ModelName.Transaction, key);
    this.data.transactions.push({
      id,
      userId: this.userId,
      accountId: spec.accountId,
      kind: spec.kind ?? TransactionKind.REGULAR,
      date: spec.date,
      time: spec.time ?? null,
      amount: spec.amount,
      categoryId: spec.categoryId ?? null,
      payeeId: spec.payeeId ?? null,
      notes: spec.notes ?? null,
      transferId,
      description: spec.description ?? null,
      importedPayee: spec.importedPayee ?? null,
      bankCategory: spec.bankCategory ?? null,
      bankId: spec.bankId ?? null,
      importHash: spec.importHash ?? null,
      ...this.stamps(),
    });
    return id;
  }

  startingBalance(accountId: string, date: Date, amount: number): string {
    return this.transaction({
      accountId,
      kind: TransactionKind.STARTING_BALANCE,
      date,
      amount,
    });
  }

  adjustment(
    accountId: string,
    date: Date,
    amount: number,
    notes?: string,
  ): string {
    return this.transaction({
      accountId,
      kind: TransactionKind.ADJUSTMENT,
      date,
      amount,
      notes,
    });
  }

  /**
   * A transfer: two `TRANSFER` rows on two accounts, opposite amounts, each
   * pointing to the other, no payee (D-24, D-70, D-72). Written next to each
   * other, so that they can go in one statement. Returns the ids, `from` first.
   */
  transfer(spec: TransferSpec): [string, string] {
    const nFrom = (this.transactionCounters.get(spec.from) ?? 0) + 1;
    this.transactionCounters.set(spec.from, nFrom);
    const nTo = (this.transactionCounters.get(spec.to) ?? 0) + 1;
    this.transactionCounters.set(spec.to, nTo);
    const keyFrom = `${spec.from}/${String(nFrom)}`;
    const keyTo = `${spec.to}/${String(nTo)}`;
    const idFrom = deriveId(this.userId, Prisma.ModelName.Transaction, keyFrom);
    const idTo = deriveId(this.userId, Prisma.ModelName.Transaction, keyTo);
    const common = { kind: TransactionKind.TRANSFER, notes: spec.notes };
    this.pushTransaction(
      {
        ...common,
        accountId: spec.from,
        date: spec.date,
        amount: -spec.amount,
        categoryId: spec.fromCategoryId,
      },
      keyFrom,
      idTo,
    );
    this.pushTransaction(
      {
        ...common,
        accountId: spec.to,
        date: spec.toDate ?? spec.date,
        amount: spec.amount,
        categoryId: spec.toCategoryId,
      },
      keyTo,
      idFrom,
    );
    return [idFrom, idTo];
  }

  /**
   * A rule at the next position, with its conditions, their references and its
   * actions, as rows of their own (D-95).
   */
  rule(spec: RuleSpec): string {
    this.rulePosition += 1;
    const position = this.rulePosition;
    const ruleId = this.idFor(Prisma.ModelName.Rule, String(position));
    this.data.rules.push({
      id: ruleId,
      userId: this.userId,
      position,
      conditionsOp: spec.conditionsOp,
      ...this.stamps(),
    });
    spec.conditions.forEach((condition, index) => {
      const conditionKey = `${String(position)}/${String(index + 1)}`;
      const conditionId = this.idFor(
        Prisma.ModelName.RuleCondition,
        conditionKey,
      );
      this.data.ruleConditions.push({
        id: conditionId,
        userId: this.userId,
        ruleId,
        position: index,
        field: condition.field,
        operator: condition.operator,
        textValues: condition.textValues ?? [],
        amount: condition.amount ?? null,
        amountTo: condition.amountTo ?? null,
        date: condition.date ?? null,
        ...this.stamps(),
      });
      for (const payeeId of condition.payeeIds ?? []) {
        this.data.ruleConditionReferences.push({
          id: this.idFor(
            Prisma.ModelName.RuleConditionReference,
            `${conditionKey}/${payeeId}`,
          ),
          userId: this.userId,
          conditionId,
          payeeId,
          accountId: null,
          ...this.stamps(),
        });
      }
      for (const accountId of condition.accountIds ?? []) {
        this.data.ruleConditionReferences.push({
          id: this.idFor(
            Prisma.ModelName.RuleConditionReference,
            `${conditionKey}/${accountId}`,
          ),
          userId: this.userId,
          conditionId,
          payeeId: null,
          accountId,
          ...this.stamps(),
        });
      }
    });
    for (const action of spec.actions) {
      this.data.ruleActions.push({
        id: this.idFor(
          Prisma.ModelName.RuleAction,
          `${String(position)}/${action.type}`,
        ),
        userId: this.userId,
        ruleId,
        type: action.type,
        payeeId: action.payeeId ?? null,
        categoryId: action.categoryId ?? null,
        accountId: action.accountId ?? null,
        notes: action.notes ?? null,
        ...this.stamps(),
      });
    }
    return ruleId;
  }

  /** A monthly budget; `month` is the first day of the month (D-17). */
  budget(
    categoryId: string,
    month: Date,
    value: { amount: number } | { percentOfIncome: number },
  ): string {
    const id = this.idFor(
      Prisma.ModelName.MonthlyBudget,
      `${categoryId}/${month.toISOString().slice(0, 7)}`,
    );
    this.data.monthlyBudgets.push({
      id,
      userId: this.userId,
      categoryId,
      month,
      amount: 'amount' in value ? value.amount : null,
      percentOfIncome:
        'percentOfIncome' in value ? value.percentOfIncome : null,
      ...this.stamps(),
    });
    return id;
  }

  /**
   * A savings goal. While it is not archived `activeAccountId` and
   * `activeNameKey` repeat the account and the name key, and are `null` once
   * it is (D-107, D-110). `keySuffix` tells apart goals that share a name key.
   */
  goal(spec: GoalSpec, keySuffix = ''): string {
    const nameKey = toNameKey(spec.name);
    const status = spec.status ?? GoalStatus.ACTIVE;
    const id = this.idFor(
      Prisma.ModelName.SavingsGoal,
      `${nameKey}${keySuffix}`,
    );
    const isArchived = status === GoalStatus.ARCHIVED;
    this.data.savingsGoals.push({
      id,
      userId: this.userId,
      name: spec.name,
      nameKey,
      targetAmount: spec.targetAmount,
      targetDate: spec.targetDate ?? null,
      accountId: spec.accountId,
      status,
      activeAccountId: isArchived ? null : spec.accountId,
      activeNameKey: isArchived ? null : nameKey,
      ...this.stamps(),
    });
    return id;
  }
}
