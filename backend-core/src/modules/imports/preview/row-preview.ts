import type { Payee } from '@prisma/client';
import type { CalendarDate } from '../../../common/calendar-date.js';
import { toNameKey } from '../../../common/name-key.js';
import {
  type ImportedPayee,
  importedPayeeFromColumn,
  importedPayeeFromDescription,
} from '../../payees/imported-payee.js';
import { PAYEE_NAME_MAX_LENGTH } from '../../payees/dto/payee-fields.js';
import {
  type CompiledRules,
  evaluateRulesPausing,
  type RuleOutcome,
} from '../../rules/engine/rule-engine.js';
import {
  type ImportCandidate,
  type ImportRow,
  ImportRowType,
  type RowProblem,
} from '../file/import-row.js';
import type { PreviewTemplate } from './preview-template.js';
import { shownCells } from './shown-cells.js';

/** What a row is for the import. */
export const PreviewRowStatus = {
  NEW: 'NEW',
  /** It cannot be read: the user corrects it or leaves it out. */
  ERROR: 'ERROR',
  /** Dated before the starting balance of the account (D-65). */
  BEFORE_STARTING_BALANCE: 'BEFORE_STARTING_BALANCE',
} as const;

export type PreviewRowStatus =
  (typeof PreviewRowStatus)[keyof typeof PreviewRowStatus];

/** Where the payee of a row comes from, in the order in which they are tried (D-22). */
export const PayeeSource = {
  RULE: 'RULE',
  /** The payee whose name is the imported payee, ignoring case (D-79). */
  NAME: 'NAME',
  /** Proposed: no payee has this name yet. */
  NEW: 'NEW',
  NONE: 'NONE',
} as const;

export type PayeeSource = (typeof PayeeSource)[keyof typeof PayeeSource];

/** Where the category of a row comes from, in the order in which they are tried (D-13). */
export const CategorySource = {
  RULE: 'RULE',
  PAYEE_DEFAULT: 'PAYEE_DEFAULT',
  /** The template's category for that of the bank (D-95). */
  BANK_MAPPING: 'BANK_MAPPING',
  NONE: 'NONE',
} as const;

export type CategorySource =
  (typeof CategorySource)[keyof typeof CategorySource];

/** Where the notes of a row come from, in the order in which they are tried. */
export const NotesSource = {
  RULE: 'RULE',
  FILE: 'FILE',
  NONE: 'NONE',
} as const;

export type NotesSource = (typeof NotesSource)[keyof typeof NotesSource];

/** A payee as the preview needs it. */
export type KnownPayee = Pick<
  Payee,
  'id' | 'name' | 'nameKey' | 'defaultCategoryId'
>;

/** The account of the file, as its rows need it. */
export interface RowAccount {
  id: string;
  isOnBudget: boolean;
  /** The date of its starting balance: nothing comes before it (D-65). */
  startingDate: CalendarDate;
}

/** What the rows of one file have in common, ready to be looked up. */
export interface RowContext {
  account: RowAccount;
  template: PreviewTemplate;
  payeesById: ReadonlyMap<string, KnownPayee>;
  payeesByNameKey: ReadonlyMap<string, KnownPayee>;
  /** The user's category for each of the bank, by its name key (D-95). */
  bankCategories: ReadonlyMap<string, string>;
  rules: CompiledRules;
}

/** Prepares what previewRow needs, once for a file. */
export const rowContext = (
  account: RowAccount,
  template: PreviewTemplate,
  payees: readonly KnownPayee[],
  rules: CompiledRules,
): RowContext => ({
  account,
  template,
  payeesById: new Map(payees.map((payee) => [payee.id, payee])),
  payeesByNameKey: new Map(payees.map((payee) => [payee.nameKey, payee])),
  bankCategories: new Map(
    template.categoryMappings.map(({ bankCategory, categoryId }) => [
      toNameKey(bankCategory),
      categoryId,
    ]),
  ),
  rules,
});

/** The payee of a row: `id` is null for one to create, and both are for none. */
export interface RowPayee {
  id: string | null;
  name: string | null;
  source: PayeeSource;
  /** The rule that gave it (D-13). */
  ruleId: string | null;
}

/** The category of a row. */
export interface RowCategory {
  id: string | null;
  source: CategorySource;
  ruleId: string | null;
}

/** The notes of a row. */
export interface RowNotes {
  value: string | null;
  source: NotesSource;
  ruleId: string | null;
}

/** A row of the file as the preview shows it. */
export interface PreviewRow {
  line: number;
  status: PreviewRowStatus;
  /** Whether the user finds it already selected for the import. */
  isSelected: boolean;
  /** Only to show the row (ImportRow.cells). */
  cells: string[];
  /** What the confirmation sends back; a value that was not read is not here. */
  original: Partial<ImportCandidate>;
  problems: RowProblem[];
  importedPayee: string | null;
  /** Null, as the category and the notes, in a row with an error. */
  payee: RowPayee | null;
  category: RowCategory | null;
  notes: RowNotes | null;
  /** The booking status of the bank, when it does not mean booked (D-85). */
  notBooked: { bankStatus: string | null } | null;
}

const NO_PAYEE: RowPayee = {
  id: null,
  name: null,
  source: PayeeSource.NONE,
  ruleId: null,
};

const NO_CATEGORY: RowCategory = {
  id: null,
  source: CategorySource.NONE,
  ruleId: null,
};

/**
 * Gives a row its payee, its category, its notes and its status (import.md §
 * Payee and category of each row). The rules see the payee found by name, and
 * can replace it; as `evaluateRulesPausing`, it awaits `pause` before each
 * regular expression. A row with an error gets nothing: the rules read the
 * date and the amount, which it may not have. Nothing is written.
 */
export async function previewRow(
  row: ImportRow,
  context: RowContext,
  pause: () => Promise<void>,
): Promise<PreviewRow> {
  const place = { line: row.line, cells: shownCells(row.cells) };
  if (row.type === ImportRowType.ERROR) {
    return {
      ...place,
      status: PreviewRowStatus.ERROR,
      isSelected: false,
      original: row.readable,
      problems: row.problems,
      importedPayee: null,
      payee: null,
      category: null,
      notes: null,
      notBooked: null,
    };
  }

  const { candidate } = row;
  const { account, template } = context;
  const imported = importedPayeeOf(candidate, template);
  const named =
    imported.text === null
      ? undefined
      : context.payeesByNameKey.get(toNameKey(imported.text));
  const outcome = await evaluateRulesPausing(
    context.rules,
    {
      accountId: account.id,
      isOnBudget: account.isOnBudget,
      date: candidate.date,
      amount: candidate.amount,
      description: candidate.description,
      importedPayee: imported.text,
      bankCategory: candidate.bankCategory,
      payeeId: named?.id ?? null,
      categoryId: null,
      notes: candidate.notes,
    },
    pause,
  );
  const payee = payeeOf(outcome, named, imported, context);
  const status =
    candidate.date < account.startingDate
      ? PreviewRowStatus.BEFORE_STARTING_BALANCE
      : PreviewRowStatus.NEW;
  const notBooked = notBookedOf(candidate, template);
  return {
    ...place,
    status,
    isSelected: status === PreviewRowStatus.NEW && notBooked === null,
    original: candidate,
    problems: [],
    importedPayee: imported.text,
    payee,
    category: account.isOnBudget
      ? categoryOf(outcome, payee, candidate, context)
      : NO_CATEGORY,
    notes: notesOf(outcome, candidate),
    notBooked,
  };
}

/**
 * The imported payee, from its column when the template has one: the bank took
 * the name out of the description, and where it left the cell empty there is
 * none (RUL-3).
 */
function importedPayeeOf(
  { description, payee }: ImportCandidate,
  { columns, payeePrefixes, genericTexts }: PreviewTemplate,
): ImportedPayee {
  const lists = { prefixes: payeePrefixes, genericTexts };
  return columns.fields.payee === undefined
    ? importedPayeeFromDescription(description, lists)
    : importedPayeeFromColumn(payee ?? '', lists);
}

function payeeOf(
  { payeeId }: RuleOutcome,
  named: KnownPayee | undefined,
  { text, isGeneric }: ImportedPayee,
  { payeesById }: RowContext,
): RowPayee {
  // One that was deleted while the request read the rules is not there.
  const ruled = payeeId && payeesById.get(payeeId.value);
  if (ruled) {
    return {
      id: ruled.id,
      name: ruled.name,
      source: PayeeSource.RULE,
      ruleId: payeeId.ruleId,
    };
  }
  if (named) {
    return {
      id: named.id,
      name: named.name,
      source: PayeeSource.NAME,
      ruleId: null,
    };
  }
  // A longer text is half a description: a name cut from it means nothing.
  const canBeNew =
    text !== null && !isGeneric && text.length <= PAYEE_NAME_MAX_LENGTH;
  return canBeNew
    ? { id: null, name: text, source: PayeeSource.NEW, ruleId: null }
    : NO_PAYEE;
}

function categoryOf(
  outcome: RuleOutcome,
  payee: RowPayee,
  { bankCategory }: ImportCandidate,
  { payeesById, bankCategories }: RowContext,
): RowCategory {
  if (outcome.categoryId) {
    return {
      id: outcome.categoryId.value,
      source: CategorySource.RULE,
      ruleId: outcome.categoryId.ruleId,
    };
  }
  const ofPayee =
    payee.id === null ? null : payeesById.get(payee.id)?.defaultCategoryId;
  if (ofPayee) {
    return { id: ofPayee, source: CategorySource.PAYEE_DEFAULT, ruleId: null };
  }
  const ofBank =
    bankCategory === null
      ? undefined
      : bankCategories.get(toNameKey(bankCategory));
  return ofBank === undefined
    ? NO_CATEGORY
    : { id: ofBank, source: CategorySource.BANK_MAPPING, ruleId: null };
}

function notesOf({ notes }: RuleOutcome, row: ImportCandidate): RowNotes {
  if (notes) {
    return {
      value: notes.value,
      source: NotesSource.RULE,
      ruleId: notes.ruleId,
    };
  }
  return {
    value: row.notes,
    source: row.notes === null ? NotesSource.NONE : NotesSource.FILE,
    ruleId: null,
  };
}

/** Anything but the value that means booked, which is the one the template names (D-165). */
function notBookedOf(
  { bookingStatus }: ImportCandidate,
  { bookedValue }: PreviewTemplate,
): PreviewRow['notBooked'] {
  if (bookedValue === null) return null;
  const isBooked =
    bookingStatus !== null &&
    toNameKey(bookingStatus) === toNameKey(bookedValue);
  return isBooked ? null : { bankStatus: bookingStatus };
}
