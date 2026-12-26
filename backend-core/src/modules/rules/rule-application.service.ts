import { Injectable } from '@nestjs/common';
import { Transaction, TransactionKind } from '@prisma/client';
import { createHash } from 'node:crypto';
import { TransactionErrorCode } from '../../common/api-error-codes.js';
import { badRequest } from '../../common/api-exceptions.js';
import { fromDbDate } from '../../common/calendar-date.js';
import { AccountBusyError, accountBusy } from '../accounts/accounts.errors.js';
import { decodeCursor, encodeCursor } from '../transactions/search-cursor.js';
import {
  APPLICATION_MAX_TRANSACTIONS,
  ApplicationChange,
  ApplicationPreview,
  ApplicationPreviewRequestDto,
  ApplicationRequestDto,
  ApplicationResult,
  PREVIEW_DEFAULT_LIMIT,
} from './dto/rule-application.dto.js';
import {
  CompiledRules,
  evaluateRulesPausing,
  RuleSettableField,
} from './engine/rule-engine.js';
import { yielding } from './engine/yielding.js';
import {
  PlannedChange,
  RuleApplicationRepository,
} from './rule-application.repository.js';
import {
  previewOutdated,
  PreviewOutdatedError,
  unknownRuleReference,
} from './rules.errors.js';
import { RulesService } from './rules.service.js';

/**
 * How long a page of the preview may evaluate, in milliseconds. Ordinary rules
 * go through 500 transactions in far less; expressions written to be slow
 * can take minutes, for a page that the user may no longer wait for.
 */
export const PREVIEW_MAX_MS = 3000;

/**
 * The rules on existing transactions, on request (D-23, RUL-6): a preview of
 * what would change, which writes nothing, and a confirmation that names the
 * transactions one by one and writes all of them, or none if one is no longer
 * as the user saw it. Only `REGULAR` transactions; a rule replaces a value
 * already set, because the user sees it first; a transfer action does nothing
 * here.
 */
@Injectable()
export class RuleApplicationService {
  constructor(
    private readonly rules: RulesService,
    private readonly transactions: RuleApplicationRepository,
  ) {}

  /**
   * A page of the transactions that the rules would change. It ends when it
   * has `limit` changes, after APPLICATION_MAX_TRANSACTIONS transactions, or
   * after PREVIEW_MAX_MS: so a page can be short, or empty, and not be the
   * last. It evaluates one transaction however long that takes, or the user
   * would never get past it. The cursor is the last transaction evaluated,
   * never the last one read, or the changes in between would be lost.
   */
  async preview(
    dto: ApplicationPreviewRequestDto,
  ): Promise<ApplicationPreview> {
    const { ruleIds, limit = PREVIEW_DEFAULT_LIMIT, cursor, ...filters } = dto;
    const after = cursor === undefined ? null : decodeCursor(cursor);
    if (cursor !== undefined && !after) {
      throw badRequest(
        'cursor: not a cursor of this preview; send the nextCursor of the previous page',
      );
    }
    const rules = await this.rules.compiled(ruleIds);
    const onBudget = await this.transactions.onBudgetAccounts();
    // One more than are evaluated, to know whether any is left.
    const rows = await this.transactions.regular(
      filters,
      after,
      APPLICATION_MAX_TRANSACTIONS + 1,
    );
    const breathe = yielding();
    const changes: ApplicationChange[] = [];
    let evaluated = 0;
    const started = performance.now();
    for (const row of rows.slice(0, APPLICATION_MAX_TRANSACTIONS)) {
      if (changes.length === limit) break;
      if (evaluated > 0 && performance.now() - started >= PREVIEW_MAX_MS) break;
      const change = await changeOf(row, rules, onBudget, breathe);
      if (change) changes.push(change);
      evaluated += 1;
      await breathe();
    }
    const last = rows[evaluated - 1];
    return {
      changes,
      evaluated,
      nextCursor:
        rows.length > evaluated
          ? encodeCursor({
              date: fromDbDate(last.date),
              createdAt: last.createdAt,
              id: last.id,
            })
          : null,
    };
  }

  /**
   * Applies the rules to the transactions named, all of them or none: 409
   * PREVIEW_OUTDATED when one changed since the preview, or when the rules now
   * give it something else. The rules run before the locks, so that a slow
   * expression holds no account; under the locks each transaction is compared
   * with the one that was evaluated. There is no limit of time: the changes
   * of a page cost no more than the page did.
   */
  async apply({
    ruleIds,
    items,
  }: ApplicationRequestDto): Promise<ApplicationResult> {
    const rules = await this.rules.compiled(ruleIds);
    const onBudget = await this.transactions.onBudgetAccounts();
    const rows = new Map(
      (
        await this.transactions.byIds(items.map((item) => item.transactionId))
      ).map((row) => [row.id, row]),
    );
    const missing = items.findIndex((item) => !rows.has(item.transactionId));
    if (missing >= 0) {
      throw unknownRuleReference(
        `items.${missing}.transactionId`,
        TransactionErrorCode.UNKNOWN_TRANSACTION,
      );
    }
    const breathe = yielding();
    const planned: PlannedChange[] = [];
    for (const { transactionId, version } of items) {
      const row = rows.get(transactionId) as Transaction;
      const change = await changeOf(row, rules, onBudget, breathe);
      if (change?.version === version) {
        planned.push({ row, values: valuesOf(change) });
      }
      await breathe();
    }
    if (planned.length < items.length) {
      throw previewOutdated(items.length - planned.length);
    }
    try {
      await this.transactions.write(planned);
    } catch (error) {
      if (error instanceof PreviewOutdatedError) {
        throw previewOutdated(error.changed);
      }
      if (error instanceof AccountBusyError) throw accountBusy();
      throw error;
    }
    return { updated: planned.length };
  }
}

/** What the rules would change of a transaction, or null for nothing. */
async function changeOf(
  row: Transaction,
  rules: CompiledRules,
  onBudget: ReadonlySet<string>,
  breathe: () => Promise<void>,
): Promise<ApplicationChange | null> {
  // Since the preview it may have become a side of a transfer.
  if (row.kind !== TransactionKind.REGULAR) return null;
  const candidate = {
    accountId: row.accountId,
    isOnBudget: onBudget.has(row.accountId),
    date: fromDbDate(row.date),
    amount: row.amount,
    description: row.description,
    importedPayee: row.importedPayee,
    bankCategory: row.bankCategory,
    payeeId: row.payeeId,
    categoryId: row.categoryId,
    notes: row.notes,
  };
  const outcome = await evaluateRulesPausing(rules, candidate, breathe);
  const changed = (field: RuleSettableField) => {
    const set = outcome[field];
    return set && set.value !== row[field]
      ? { from: row[field], to: set.value, ruleId: set.ruleId }
      : null;
  };
  const change = {
    payeeId: changed(RuleSettableField.PAYEE),
    categoryId: changed(RuleSettableField.CATEGORY),
    notes: changed(RuleSettableField.NOTES),
  };
  if (!change.payeeId && !change.categoryId && !change.notes) return null;
  return {
    transactionId: row.id,
    version: versionOf(row, change),
    accountId: row.accountId,
    date: candidate.date,
    amount: row.amount,
    description: row.description,
    importedPayee: row.importedPayee,
    ...change,
  };
}

/**
 * 128 bits of a SHA-256 of the transaction as it is and of the values it would
 * take: enough that two never coincide by chance, and short enough for the
 * body of a confirmation. The rule that gives a value is not part of it: the
 * user confirms the values.
 */
function versionOf(
  row: Transaction,
  change: Pick<ApplicationChange, RuleSettableField>,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        row.id,
        row.updatedAt.toISOString(),
        [row.payeeId, row.categoryId, row.notes],
        [change.payeeId?.to, change.categoryId?.to, change.notes?.to],
      ]),
    )
    .digest()
    .subarray(0, 16)
    .toString('base64url');
}

function valuesOf(change: ApplicationChange): PlannedChange['values'] {
  return {
    payeeId: change.payeeId?.to,
    categoryId: change.categoryId?.to,
    notes: change.notes?.to,
  };
}
