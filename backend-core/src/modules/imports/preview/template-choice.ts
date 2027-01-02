import { BankFileErrorCode } from '../../../common/api-error-codes.js';
import {
  BANK_TEXT_MAX_LENGTH,
  CSV_DELIMITERS,
  FILE_MAX_COLUMNS,
} from '../../import-templates/dto/import-template-fields.js';
import type { ImportTemplateResponse } from '../../import-templates/dto/import-template-response.dto.js';
import { BankFileError } from '../file/bank-file.errors.js';
import {
  type BankSheet,
  type BankSheetRow,
  BankSheetType,
  cellText,
} from '../file/bank-sheet.js';
import { hasHeaderRow } from '../file/header-row.js';
import { type BankFileResult, mapBankSheet } from '../file/map-bank-sheet.js';
import { type OpenedFile, openBankFile } from './opened-file.js';
import type { PreviewTemplate } from './preview-template.js';
import { namedCells } from './shown-cells.js';

/** Why a file was read with a template, or with none (D-15, D-43, D-83). */
export const TemplateChoice = {
  /** The mapping made by hand, sent with the file. */
  MAPPING: 'MAPPING',
  /** The template that the user chose for this file. */
  CHOSEN: 'CHOSEN',
  ACCOUNT_DEFAULT: 'ACCOUNT_DEFAULT',
  /** Proposed: the only template whose saved header is in the file. */
  HEADER_MATCH: 'HEADER_MATCH',
  /** No template was applied: the user chooses one, or maps the columns. */
  NONE: 'NONE',
} as const;

export type TemplateChoice =
  (typeof TemplateChoice)[keyof typeof TemplateChoice];

/** A template of the user, as the choice needs it. */
export type SavedTemplate = PreviewTemplate &
  Pick<ImportTemplateResponse, 'id' | 'name' | 'header'>;

/** What can read a file, in the order in which it is tried. */
export interface TemplateSources {
  /** What the request names, one of the two; null when it names nothing. */
  given:
    | { mapping: PreviewTemplate; template: null }
    | { mapping: null; template: SavedTemplate }
    | null;
  accountDefault: SavedTemplate | null;
  /** Every template of the user, among which the header is looked for. */
  saved: readonly SavedTemplate[];
}

/** The first rows of a file read with one delimiter, to map its columns by hand. */
export interface FileSample {
  /** Null for an xlsx, which has none. */
  delimiter: string | null;
  rows: { line: number; cells: string[] }[];
}

/** A file, and what read it. */
export interface FileReading {
  type: BankSheetType;
  /** Whether another sheet, which was not read, has data too. */
  hasMoreSheets: boolean;
  choice: TemplateChoice;
  /** The saved template that read it; null for a mapping, and for NONE. */
  template: SavedTemplate | null;
  /** The rows, and the template or the mapping they were read with; null for NONE. */
  read: { with: PreviewTemplate; result: BankFileResult } | null;
  /** The templates with the same header, when they are more than one. */
  candidates: readonly SavedTemplate[];
  /** Why the default template of the account could not read the file. */
  skippedDefault: BankFileErrorCode | null;
  /** Only for NONE. */
  samples: FileSample[];
}

/**
 * The errors of a file that another template could read: the bank changed its
 * columns, or the file is of another account.
 */
const OTHER_TEMPLATE_CODES: ReadonlySet<BankFileErrorCode> = new Set([
  BankFileErrorCode.DELIMITER_MISSING,
  BankFileErrorCode.COLUMNS_NOT_FOUND,
  BankFileErrorCode.COLUMN_REPEATED,
  BankFileErrorCode.COLUMN_OUT_OF_RANGE,
]);

/** Those that in a csv can come from the delimiter of the template. */
const OTHER_DELIMITER_CODES: ReadonlySet<BankFileErrorCode> = new Set([
  BankFileErrorCode.QUOTE_NOT_CLOSED,
  BankFileErrorCode.TOO_MANY_CELLS,
]);

/**
 * Reads a file with the first template that applies (import.md § Uploading a
 * file): what the request names; the default of the account; the only one
 * whose saved header is in the file. What the request names must read it, or
 * the error is the answer. A default that cannot read it gives way: otherwise
 * the user would never get to map the columns of a file that the bank changed.
 * Two templates with the same header are never told apart here: they can read
 * the sign in opposite ways. Throws a BankFileError.
 */
export async function readWithTemplate(
  bytes: Uint8Array,
  { given, accountDefault, saved }: TemplateSources,
): Promise<FileReading> {
  const file = await openBankFile(bytes);
  if (given) {
    return given.mapping
      ? applied(file, TemplateChoice.MAPPING, given.mapping, null)
      : applied(file, TemplateChoice.CHOSEN, given.template, given.template);
  }

  let skipped: BankFileError | null = null;
  if (accountDefault) {
    try {
      return await applied(
        file,
        TemplateChoice.ACCOUNT_DEFAULT,
        accountDefault,
        accountDefault,
      );
    } catch (error) {
      if (!canOtherTemplateRead(error, file.type)) throw error;
      skipped = error;
    }
  }

  const skippedDefault = skipped?.code ?? null;
  const candidates = withSameHeader(file, saved);
  if (candidates.length === 1) {
    const [only] = candidates;
    return {
      ...(await applied(file, TemplateChoice.HEADER_MATCH, only, only)),
      skippedDefault,
    };
  }
  return {
    type: file.type,
    hasMoreSheets: file.hasMoreSheets,
    choice: TemplateChoice.NONE,
    template: null,
    read: null,
    candidates,
    skippedDefault,
    samples: samplesOf(file, skipped),
  };
}

async function applied(
  file: OpenedFile,
  choice: TemplateChoice,
  template: PreviewTemplate,
  saved: SavedTemplate | null,
): Promise<FileReading> {
  const result = mapBankSheet(await file.read(template.delimiter), template);
  return {
    type: file.type,
    hasMoreSheets: file.hasMoreSheets,
    choice,
    template: saved,
    read: { with: template, result },
    candidates: [],
    skippedDefault: null,
    samples: [],
  };
}

function canOtherTemplateRead(
  error: unknown,
  type: BankSheetType,
): error is BankFileError {
  return (
    error instanceof BankFileError &&
    (OTHER_TEMPLATE_CODES.has(error.code) ||
      (type === BankSheetType.CSV && OTHER_DELIMITER_CODES.has(error.code)))
  );
}

/**
 * The templates whose saved header is one of the first rows. Those of a csv
 * are read with the delimiter of each template, so one without is left out; a
 * delimiter that cannot read them is not that of the file.
 */
function withSameHeader(
  file: OpenedFile,
  saved: readonly SavedTemplate[],
): SavedTemplate[] {
  const firstRows = new Map<string | null, BankSheet | null>();
  return saved.filter(({ header, delimiter }) => {
    if (header.length === 0) return false;
    const key = file.type === BankSheetType.CSV ? delimiter : null;
    if (!firstRows.has(key)) {
      const first = attempt(() => file.firstRows(key));
      firstRows.set(
        key,
        first instanceof BankFileError
          ? null
          : { ...first, rows: first.rows.filter(canBeHeader) },
      );
    }
    const sheet = firstRows.get(key);
    return sheet ? hasHeaderRow(sheet, header) : false;
  });
}

/**
 * Whether a template can have saved this row as its header. hasHeaderRow goes
 * through the rows again for each template, which on texts of some MiB takes
 * seconds: those rows are left out once.
 */
const canBeHeader = ({ cells }: BankSheetRow): boolean => {
  const names = cells.map(cellText);
  return (
    names.findLastIndex((name) => name !== '') < FILE_MAX_COLUMNS &&
    names.every((name) => name.length <= BANK_TEXT_MAX_LENGTH)
  );
};

/**
 * The first rows to map the columns from. A csv has them once for each
 * delimiter that gives at least two columns: the user sees which table is
 * right, and no delimiter is guessed (D-169). When none does, the
 * user has nothing to map: the answer is why the default of the account could
 * not read the file, `skipped`, or else the error of the first delimiter that
 * stopped. With neither, the file is a text of one column: no sample.
 */
function samplesOf(
  file: OpenedFile,
  skipped: BankFileError | null,
): FileSample[] {
  const delimiters =
    file.type === BankSheetType.CSV ? CSV_DELIMITERS : ([null] as const);
  const samples: FileSample[] = [];
  let failure = skipped;
  for (const delimiter of delimiters) {
    const first = attempt(() => file.firstRows(delimiter));
    if (first instanceof BankFileError) {
      failure ??= first;
    } else if (
      file.type === BankSheetType.XLSX ||
      first.rows.some(({ cells }) => cells.length > 1)
    ) {
      samples.push({
        delimiter,
        rows: first.rows.map(({ line, cells }) => ({
          line,
          cells: namedCells(cells.map(cellText)),
        })),
      });
    }
  }
  if (samples.length === 0 && failure) throw failure;
  return samples;
}

/** What `read` gives, or the error of the file that stopped it. */
function attempt(read: () => BankSheet): BankSheet | BankFileError {
  try {
    return read();
  } catch (error) {
    if (error instanceof BankFileError) return error;
    throw error;
  }
}
