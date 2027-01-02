import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../common/env.schema.js';
import { accountClosed } from '../accounts/accounts.errors.js';
import type { ImportMappingDto } from '../import-templates/dto/import-mapping.dto.js';
import { ImportTemplatesService } from '../import-templates/import-templates.service.js';
import { yielding } from '../rules/engine/yielding.js';
import { RulesService } from '../rules/rules.service.js';
import type { ImportPreviewRequestDto } from './dto/import-preview-request.dto.js';
import type { ImportPreview } from './dto/import-preview-response.dto.js';
import { BankFileError } from './file/bank-file.errors.js';
import type { BankFileResult } from './file/map-bank-sheet.js';
import type { ImportRow } from './file/import-row.js';
import { ImportRowType } from './file/import-row.js';
import { ImportPreviewRepository } from './import-preview.repository.js';
import {
  rulesTooSlow,
  tooManyRowsToImport,
  tooMuchText,
  unknownAccount,
  unknownCategoryInMapping,
  unknownTemplate,
  unreadableFile,
} from './imports.errors.js';
import {
  importLimits,
  type ImportLimits,
  originalBytes,
} from './preview/import-limits.js';
import { templateOfMapping } from './preview/preview-template.js';
import {
  fileDates,
  proposeNewPayees,
  totalsOf,
  unmappedBankCategories,
} from './preview/preview-summary.js';
import {
  type PreviewRow,
  previewRow,
  type RowContext,
  rowContext,
} from './preview/row-preview.js';
import { savableHeader } from './preview/shown-cells.js';
import {
  type FileReading,
  readWithTemplate,
  type TemplateSources,
} from './preview/template-choice.js';

/**
 * How long the rules may run on the rows of a file, in milliseconds. 300
 * regular expressions on 1,500 rows with the longest texts take 6 s; only
 * expressions written to be slow, or a server set for 10,000 rows, come to 30.
 */
export const RULES_MAX_MS = 30_000;

/** A file without rows: the one that no template reads. */
const NO_ROWS = {
  header: [],
  emptyRows: 0,
  filteredRows: 0,
} satisfies Partial<BankFileResult>;

/**
 * The preview of an import (import.md § The preview): what a file holds and
 * what would be imported, for one account. It writes nothing, and keeps
 * nothing for the confirmation (ADR-0004).
 */
@Injectable()
export class ImportPreviewService {
  constructor(
    private readonly repository: ImportPreviewRepository,
    private readonly templates: ImportTemplatesService,
    private readonly rules: RulesService,
    @Inject(ConfigService) private readonly config: ConfigService<Env, true>,
  ) {}

  /**
   * Everything is read from the database before the file: from its first byte
   * to its last row nothing is awaited that would let another file in between,
   * so two are never in memory together while they are read (D-172).
   */
  async preview(
    bytes: Uint8Array,
    { accountId, importTemplateId, mapping }: ImportPreviewRequestDto,
  ): Promise<ImportPreview> {
    const account = await this.repository.account(accountId);
    if (!account) throw unknownAccount();
    if (account.isClosed) throw accountClosed();
    const [saved, payees, rules] = await Promise.all([
      this.templates.list(),
      this.repository.payees(),
      this.rules.compiled(null),
    ]);
    const byId = (id: string | null | undefined) =>
      saved.find((template) => template.id === id) ?? null;
    const chosen = byId(importTemplateId);
    if (importTemplateId !== undefined && !chosen) throw unknownTemplate();
    if (mapping) await this.checkCategories(mapping);

    const limits = importLimits(
      this.config.get('UPLOAD_MAX_BYTES', { infer: true }),
    );
    const reading = await readFile(
      bytes,
      {
        given: mapping
          ? { mapping: templateOfMapping(mapping), template: null }
          : chosen && { mapping: null, template: chosen },
        accountDefault: byId(account.defaultImportTemplateId),
        saved,
      },
      limits,
    );
    const rows = reading.read
      ? await previewRows(
          reading.read.result.rows,
          rowContext(account, reading.read.with, payees, rules),
        )
      : [];
    return toPreview(accountId, reading, rows);
  }

  /** 422 for the first category of a mapping that the user does not have (D-143). */
  private async checkCategories({
    categoryMappings = [],
  }: ImportMappingDto): Promise<void> {
    const ids = categoryMappings.map(({ categoryId }) => categoryId);
    const found = await this.repository.categoryIds(ids);
    const missing = ids.findIndex((id) => !found.has(id));
    if (missing !== -1) throw unknownCategoryInMapping(missing);
  }
}

/** Reads the file and refuses one that is over the limits of an import. */
async function readFile(
  bytes: Uint8Array,
  sources: TemplateSources,
  limits: ImportLimits,
): Promise<FileReading> {
  try {
    const reading = await readWithTemplate(bytes, sources);
    checkLimits(reading.read?.result.rows ?? [], limits);
    return reading;
  } catch (error) {
    if (error instanceof BankFileError) throw unreadableFile(error, limits);
    throw error;
  }
}

function checkLimits(rows: readonly ImportRow[], limits: ImportLimits): void {
  if (rows.length > limits.maxRows) throw tooManyRowsToImport(limits);
  let bytes = 0;
  for (const row of rows) {
    bytes += originalBytes(
      row.type === ImportRowType.CANDIDATE ? row.candidate : row.readable,
    );
    if (bytes > limits.maxOriginalBytes) throw tooMuchText(limits);
  }
}

/** Runs the rules on every row, letting the other requests run, for RULES_MAX_MS at most. */
async function previewRows(
  rows: readonly ImportRow[],
  context: RowContext,
): Promise<PreviewRow[]> {
  const started = performance.now();
  const breathe = yielding();
  const pause = async () => {
    if (performance.now() - started >= RULES_MAX_MS) {
      throw rulesTooSlow(RULES_MAX_MS / 1000);
    }
    await breathe();
  };
  const previewed: PreviewRow[] = [];
  for (const row of rows) {
    previewed.push(await previewRow(row, context, pause));
    await pause();
  }
  return previewed;
}

function toPreview(
  accountId: string,
  reading: FileReading,
  previewed: readonly PreviewRow[],
): ImportPreview {
  const { rows, newPayees } = proposeNewPayees(previewed);
  const { header, ...counts } = reading.read?.result ?? NO_ROWS;
  return {
    accountId,
    file: {
      type: reading.type,
      header: savableHeader(header),
      ...fileDates(rows),
      hasMoreSheets: reading.hasMoreSheets,
    },
    template: {
      choice: reading.choice,
      id: reading.template?.id ?? null,
      name: reading.template?.name ?? null,
      candidates: reading.candidates.map(({ id, name }) => ({ id, name })),
      skippedDefault: reading.skippedDefault,
    },
    samples: reading.samples,
    rows,
    proposals: { newPayees },
    unmappedBankCategories: unmappedBankCategories(
      rows,
      reading.read?.with.categoryMappings ?? [],
    ),
    totals: totalsOf(rows, counts),
  };
}
