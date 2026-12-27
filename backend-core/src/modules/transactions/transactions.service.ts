import { Injectable } from '@nestjs/common';
import { Transaction, TransactionKind } from '@prisma/client';
import { TransactionField } from './dto/transaction-fields.js';
import {
  AccountErrorCode,
  PayeeErrorCode,
} from '../../common/api-error-codes.js';
import { badRequest } from '../../common/api-exceptions.js';
import { fromDbDate } from '../../common/calendar-date.js';
import { isValidCents } from '../../common/money.schema.js';
import { AccountState } from '../accounts/account-lock.js';
import {
  AccountBusyError,
  AccountMissingError,
  accountBusy,
  accountClosed,
  dateBeforeStartingBalance,
} from '../accounts/accounts.errors.js';
import {
  CompiledRules,
  evaluateRules,
  RuleSettableField,
} from '../rules/engine/rule-engine.js';
import { RulesService } from '../rules/rules.service.js';
import { CreateTransactionDto } from './dto/create-transaction.dto.js';
import { UpdateTransactionDto } from './dto/update-transaction.dto.js';
import {
  SEARCH_DEFAULT_LIMIT,
  SearchTransactionsDto,
} from './dto/search-transactions.dto.js';
import { decodeCursor, encodeCursor } from './search-cursor.js';
import {
  SearchPage,
  TransactionResponse,
} from './dto/transaction-response.dto.js';
import { toTransactionResponse } from './transaction.mapper.js';
import { checkCategory } from './transfer-pair.js';
import {
  balanceMovedByEdit,
  isCategoryAllowed,
  categoryRefusal,
  isPayeeAllowed,
} from './transaction-rules.js';
import {
  categoryNotAllowed,
  kindNotConvertible,
  LockedAccountsChangedError,
  payeeNotAllowed,
  startingBalanceReadOnly,
  transactionNotFound,
  transferAmountOutOfRange,
  transferAmountZero,
  unknownReference,
} from './transactions.errors.js';
import {
  isReferenceGone,
  LockedLedger,
  TransactionsRepository,
} from './transactions.repository.js';

/**
 * The rules of a transaction (balances.md, categories.md, data model
 * § Transaction): its kind, its date against the starting balance, where a
 * category and a payee may be. Every write runs under the account lock and
 * checks what it decides on the state read there (D-139). Errors leave as HTTP
 * exceptions with a stable code (D-140).
 */
@Injectable()
export class TransactionsService {
  constructor(
    private readonly transactions: TransactionsRepository,
    private readonly rules: RulesService,
  ) {}

  /** One transaction of the user. */
  async get(id: string): Promise<TransactionResponse> {
    const row = await this.transactions.findById(id);
    if (!row) throw transactionNotFound();
    return this.respond(row);
  }

  /**
   * A page of the transactions that match the filters, newest first, and the
   * cursor of the next page (D-40). The uncategorised view is
   * `categoryIds: [null]` (CAT-3).
   */
  async search(dto: SearchTransactionsDto): Promise<SearchPage> {
    const { limit = SEARCH_DEFAULT_LIMIT, cursor, ...filters } = dto;
    const after = cursor === undefined ? null : decodeCursor(cursor);
    if (cursor !== undefined && !after) {
      throw badRequest(
        'cursor: not a cursor of this search; send the nextCursor of the previous page',
      );
    }
    // One more than the page, to know whether another page follows.
    const rows = await this.transactions.search(filters, after, limit + 1);
    const page = rows.slice(0, limit);
    const others = await this.transactions.transferAccounts(page);
    const last = page.at(-1);
    return {
      items: page.map((row) =>
        toTransactionResponse(
          row,
          row.transferId ? (others.get(row.transferId) ?? null) : null,
        ),
      ),
      nextCursor:
        rows.length > limit && last
          ? encodeCursor({
              date: fromDbDate(last.date),
              createdAt: last.createdAt,
              id: last.id,
            })
          : null,
    };
  }

  /**
   * Creates a `REGULAR` transaction (D-25), never dated before the starting
   * balance of its account (D-65, BAL-6), with a category only on an
   * on-budget account (D-96). The rules fill the fields left out of the
   * request, and no other (D-94, RUL-10).
   */
  async create(dto: CreateTransactionDto): Promise<TransactionResponse> {
    for (let attempt = 0; ; attempt++) {
      // Read before the lock, which then holds the account no longer than it
      // must. What a rule sets can be deleted in between: the rules are then
      // read again, once, because the user named nothing wrong.
      const rules = await this.rules.compiled(null);
      let hasReferenceFromRules = false;
      try {
        const row = await this.transactions.withLocked(
          [dto.accountId],
          async (ledger, [account]) => {
            await checkNewTransaction(ledger, account, dto);
            const given = givenByRules(dto, account, rules);
            hasReferenceFromRules = Boolean(given.payeeId ?? given.categoryId);
            return ledger.create({
              accountId: dto.accountId,
              kind: TransactionKind.REGULAR,
              date: dto.date,
              amount: dto.amount,
              categoryId: dto.categoryId ?? given.categoryId,
              payeeId: dto.payeeId ?? given.payeeId,
              notes: dto.notes ?? given.notes,
            });
          },
        );
        return await this.respond(row);
      } catch (error) {
        if (attempt === 0 && hasReferenceFromRules && isReferenceGone(error))
          continue;
        if (error instanceof AccountMissingError) {
          throw unknownReference(
            TransactionField.ACCOUNT,
            AccountErrorCode.UNKNOWN_ACCOUNT,
          );
        }
        throw translate(error);
      }
    }
  }

  /**
   * Edits a transaction under the lock of its accounts. A starting balance is
   * not edited here (D-65); `kind: REGULAR` converts an adjustment (D-69). On
   * a side of a transfer the amount and the notes change on both sides, the
   * date and the category on this one only (D-73, TRF-9).
   */
  async update(
    id: string,
    dto: UpdateTransactionDto,
  ): Promise<TransactionResponse> {
    // An empty body changes nothing, not even updatedAt.
    if (Object.keys(dto).length === 0) return this.get(id);
    const row = await this.onTransaction(
      id,
      async (ledger, { row, account, counterpart, other }) => {
        if (row.kind === TransactionKind.STARTING_BALANCE)
          throw startingBalanceReadOnly();
        // On a closed account only the classification changes (D-115).
        const moved = balanceMovedByEdit(
          {
            isAmountChanged:
              dto.amount !== undefined && dto.amount !== row.amount,
            isDateChanged:
              dto.date !== undefined && dto.date !== fromDbDate(row.date),
          },
          counterpart !== null,
        );
        await assertOpen(ledger, [
          ...(moved.isOwnMoved ? [account] : []),
          ...(moved.isOtherMoved && other ? [other] : []),
        ]);
        let kind = row.kind;
        if (
          dto.kind === TransactionKind.REGULAR &&
          row.kind !== TransactionKind.REGULAR
        ) {
          if (row.kind !== TransactionKind.ADJUSTMENT)
            throw kindNotConvertible(row.kind);
          kind = TransactionKind.REGULAR;
        }
        const start = account.startingBalance.date;
        if (dto.date !== undefined && dto.date < start) {
          throw dateBeforeStartingBalance(dto.date, start);
        }
        if (kind === TransactionKind.TRANSFER && dto.amount !== undefined) {
          if (dto.amount === 0) throw transferAmountZero();
          if (!isValidCents(-dto.amount)) throw transferAmountOutOfRange();
        }
        if (dto.categoryId) {
          const isOtherOnBudget = other?.isOnBudget ?? null;
          if (!isCategoryAllowed(kind, account.isOnBudget, isOtherOnBudget)) {
            throw categoryNotAllowed(categoryRefusal(kind, account.isOnBudget));
          }
          await checkCategory(ledger, dto.categoryId);
        }
        if (dto.payeeId) {
          assertPayeeAllowed(kind);
          await checkPayee(ledger, dto.payeeId);
        }
        const updated = await ledger.update(row.id, {
          kind,
          date: dto.date,
          amount: dto.amount,
          categoryId: dto.categoryId,
          payeeId: dto.payeeId,
          notes: dto.notes,
        });
        if (
          counterpart &&
          (dto.amount !== undefined || dto.notes !== undefined)
        ) {
          // In sync on both sides (D-73).
          await ledger.update(counterpart.id, {
            amount: dto.amount === undefined ? undefined : -dto.amount,
            notes: dto.notes,
          });
        }
        return updated;
      },
    );
    return this.respond(row);
  }

  /**
   * Deletes a transaction under the lock of its accounts; a side of a
   * transfer with the other side (D-24, TRF-5). A starting balance is deleted
   * only with its account (D-65).
   */
  async remove(id: string): Promise<void> {
    await this.onTransaction(
      id,
      async (ledger, { row, account, counterpart, other }) => {
        if (row.kind === TransactionKind.STARTING_BALANCE)
          throw startingBalanceReadOnly();
        // A deletion moves the balance of both sides of a transfer (D-115).
        await assertOpen(ledger, other ? [account, other] : [account]);
        await ledger.remove(counterpart ? [row.id, counterpart.id] : [row.id]);
      },
    );
  }

  /**
   * Runs `work` on a transaction of the user under the lock of its accounts,
   * its own and, for a side of a transfer, the other side's, in order of id
   * (D-139). The accounts to lock are read first; under the lock the
   * transaction and its other side are read again, and if their accounts are
   * no longer the ones locked (it became a side of a transfer, or stopped
   * being one, or a locked account was deleted, meanwhile) the write starts
   * again once, then answers ACCOUNT_BUSY (D-144).
   */
  private async onTransaction<T>(
    id: string,
    work: (ledger: LockedLedger, locked: LockedTransaction) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const accountIds = await this.transactions.accountsOf(id);
      if (!accountIds) throw transactionNotFound();
      try {
        return await this.transactions.withLocked(
          accountIds,
          async (ledger, accounts) => {
            const row = await ledger.find(id);
            if (!row) throw transactionNotFound();
            const counterpart = row.transferId
              ? await ledger.find(row.transferId)
              : null;
            const now = counterpart
              ? [row.accountId, counterpart.accountId]
              : [row.accountId];
            if (now.join() !== accountIds.join()) {
              throw new LockedAccountsChangedError();
            }
            const [account, other] = accounts;
            return work(ledger, {
              row,
              account,
              counterpart,
              other: counterpart ? other : null,
            });
          },
        );
      } catch (error) {
        // A locked account gone is a change of the accounts too: the other
        // side's account deleted meanwhile (a forced deletion, #134) leaves
        // the transaction a REGULAR one; with its own account it is gone, and
        // the next read answers 404.
        if (
          error instanceof LockedAccountsChangedError ||
          error instanceof AccountMissingError
        ) {
          if (attempt === 0) continue;
          throw accountBusy();
        }
        throw translate(error);
      }
    }
  }

  private async respond(row: Transaction): Promise<TransactionResponse> {
    const others = await this.transactions.transferAccounts([row]);
    return toTransactionResponse(
      row,
      row.transferId ? (others.get(row.transferId) ?? null) : null,
    );
  }
}

/** A transaction read again under the lock of its accounts. */
export interface LockedTransaction {
  row: Transaction;
  /** The account of the transaction. */
  account: AccountState;
  /** The other side, for a transfer. */
  counterpart: Transaction | null;
  /** The account of the other side, for a transfer. */
  other: AccountState | null;
}

/**
 * 409 ACCOUNT_CLOSED, naming the account and inviting to reopen it, when any
 * of `accounts`, read under the lock, is closed: nothing that moves the
 * balance of a closed account is accepted (D-115, BAL-16), from the other
 * side of a transfer too.
 */
export async function assertOpen(
  ledger: LockedLedger,
  accounts: AccountState[],
): Promise<void> {
  const closed = accounts.find((account) => account.closedAt !== null);
  if (closed) throw accountClosed(await ledger.accountName(closed.id));
}

/** Refuses a transaction that its account cannot take, or that names no row. */
async function checkNewTransaction(
  ledger: LockedLedger,
  account: AccountState,
  dto: CreateTransactionDto,
): Promise<void> {
  await assertOpen(ledger, [account]);
  const start = account.startingBalance.date;
  if (dto.date < start) throw dateBeforeStartingBalance(dto.date, start);
  if (dto.categoryId !== undefined) {
    if (!isCategoryAllowed(TransactionKind.REGULAR, account.isOnBudget, null)) {
      throw categoryNotAllowed(
        categoryRefusal(TransactionKind.REGULAR, account.isOnBudget),
      );
    }
    await checkCategory(ledger, dto.categoryId);
  }
  if (dto.payeeId !== undefined) await checkPayee(ledger, dto.payeeId);
}

/**
 * What the rules give to a transaction entered by hand, which has no text of
 * the bank: only the fields that the request leaves out (D-94). A transfer
 * action does nothing here.
 */
function givenByRules(
  dto: CreateTransactionDto,
  account: AccountState,
  rules: CompiledRules,
): Partial<Record<RuleSettableField, string>> {
  const { payeeId = null, categoryId = null, notes = null } = dto;
  const filled = Object.entries({ payeeId, categoryId, notes })
    .filter(([, value]) => value !== null)
    .map(([field]) => field as RuleSettableField);
  const outcome = evaluateRules(
    rules,
    {
      accountId: account.id,
      isOnBudget: account.isOnBudget,
      date: dto.date,
      amount: dto.amount,
      description: null,
      importedPayee: null,
      bankCategory: null,
      payeeId,
      categoryId,
      notes,
    },
    new Set(filled),
  );
  return {
    payeeId: outcome.payeeId?.value,
    categoryId: outcome.categoryId?.value,
    notes: outcome.notes?.value,
  };
}

/** 422 UNKNOWN_PAYEE unless the user has the payee (D-143). */
export async function checkPayee(
  ledger: LockedLedger,
  payeeId: string,
): Promise<void> {
  if (!(await ledger.isKnownPayee(payeeId))) {
    throw unknownReference(
      TransactionField.PAYEE,
      PayeeErrorCode.UNKNOWN_PAYEE,
    );
  }
}

/** Whether a payee may be on a transaction of this kind; 422 otherwise. */
export function assertPayeeAllowed(kind: Transaction['kind']): void {
  if (!isPayeeAllowed(kind)) {
    throw payeeNotAllowed(
      kind === TransactionKind.TRANSFER
        ? 'a transfer has no payee (D-72)'
        : `a ${kind} has no payee`,
    );
  }
}

/** The HTTP answer to a domain error of the account lock; anything else as it is. */
export function translate(error: unknown): unknown {
  if (error instanceof AccountBusyError) return accountBusy();
  return error;
}
