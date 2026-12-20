import { Injectable } from '@nestjs/common';
import { Transaction } from '@prisma/client';
import { fromDbDate } from '../../common/calendar-date.js';
import { AccountState } from '../accounts/account-lock.js';
import {
  AccountMissingError,
  dateBeforeStartingBalance,
} from '../accounts/accounts.errors.js';
import { fitsInCents } from '../../common/money.schema.js';
import { CreateTransferDto } from './dto/create-transfer.dto.js';
import { LinkTransferDto } from './dto/link-transfer.dto.js';
import { TransferFromTransactionDto } from './dto/transfer-from-transaction.dto.js';
import { TransferPair } from './dto/transaction-response.dto.js';
import { toTransactionResponse } from './transaction.mapper.js';
import {
  amountsNotOpposite,
  notesDiffer,
  categoryNotAllowed,
  counterpartBeforeStartingBalance,
  notTransferable,
  transferAmountOutOfRange,
  transferAmountZero,
  transferSameAccount,
  unknownReference,
} from './transactions.errors.js';
import {
  LockedLedger,
  TransactionsRepository,
} from './transactions.repository.js';
import { checkCategory, translate } from './transactions.service.js';

/**
 * The rules of a transfer (transfers.md): a pair of `TRANSFER` transactions
 * on two different accounts of the user, with opposite amounts, each pointing
 * to the other, written in one database transaction (D-24, D-70), under the
 * lock of both accounts taken in one query in order of id (D-139). No payee
 * on either side (D-72); a category only on the on-budget side of a transfer
 * that crosses the on/off-budget boundary (D-71); no side before the starting
 * balance of its account (D-65, D-114). Editing and deleting a side are the
 * transaction routes (TransactionsService).
 */
@Injectable()
export class TransfersService {
  constructor(private readonly transactions: TransactionsRepository) {}

  /** Records a transfer by hand, both sides on the date given (D-24). */
  async create(dto: CreateTransferDto): Promise<TransferPair> {
    if (dto.fromAccountId.toLowerCase() === dto.toAccountId.toLowerCase()) {
      throw transferSameAccount('toAccountId');
    }
    let pair: [Transaction, Transaction];
    try {
      pair = await this.transactions.withLocked(
        [dto.fromAccountId, dto.toAccountId],
        async (ledger, [from, to]) => {
          const fromStart = from.startingBalance.date;
          if (dto.date < fromStart) {
            throw dateBeforeStartingBalance(dto.date, fromStart);
          }
          await checkCounterpartDate(ledger, to, dto.date);
          let fromCategory: string | null = null;
          let toCategory: string | null = null;
          if (dto.categoryId !== undefined) {
            assertCrossing(from, to);
            await checkCategory(ledger, dto.categoryId);
            if (from.isOnBudget) fromCategory = dto.categoryId;
            else toCategory = dto.categoryId;
          }
          const source = await ledger.create({
            accountId: from.id,
            kind: 'TRANSFER',
            date: dto.date,
            amount: -dto.amount,
            categoryId: fromCategory,
            notes: dto.notes,
          });
          const destination = await ledger.create({
            accountId: to.id,
            kind: 'TRANSFER',
            date: dto.date,
            amount: dto.amount,
            categoryId: toCategory,
            notes: dto.notes,
            transferId: source.id,
          });
          const linked = await ledger.update(source.id, {
            transferId: destination.id,
          });
          return [linked, destination];
        },
      );
    } catch (error) {
      if (error instanceof AccountMissingError) {
        const field = error.ids.includes(dto.fromAccountId.toLowerCase())
          ? 'fromAccountId'
          : 'toAccountId';
        throw unknownReference(field, 'UNKNOWN_ACCOUNT');
      }
      throw translate(error);
    }
    return toPair(pair[0], pair[1]);
  }

  /**
   * Turns a REGULAR transaction into the first side of a transfer (R7): it
   * loses its payee (D-72) and keeps its category only on the on-budget side
   * of a crossing (D-71); the counterpart gets the opposite amount, the same
   * date and the same notes on `accountId`, which must not open after that
   * date (D-114).
   */
  async fromTransaction(
    dto: TransferFromTransactionDto,
  ): Promise<TransferPair> {
    const accountIds = await this.transactions.accountsOf(dto.transactionId);
    if (!accountIds) {
      throw unknownReference('transactionId', 'UNKNOWN_TRANSACTION');
    }
    const [sourceAccountId] = accountIds;
    const targetId = dto.accountId.toLowerCase();
    if (sourceAccountId === targetId) {
      throw transferSameAccount('accountId');
    }
    let pair: [Transaction, Transaction];
    try {
      pair = await this.transactions.withLocked(
        [sourceAccountId, targetId],
        async (ledger, accounts) => {
          const row = await ledger.find(dto.transactionId);
          // Deleted, or moved to another account, while the lock was awaited.
          if (!row || row.accountId !== sourceAccountId) {
            throw unknownReference('transactionId', 'UNKNOWN_TRANSACTION');
          }
          if (row.kind !== 'REGULAR') {
            throw notTransferable('transactionId', row.kind);
          }
          if (row.amount === 0) throw transferAmountZero();
          if (!fitsInCents(-row.amount)) throw transferAmountOutOfRange();
          const source = accounts.find((a) => a.id === sourceAccountId)!;
          const target = accounts.find((a) => a.id === targetId)!;
          const date = fromDbDate(row.date);
          await checkCounterpartDate(ledger, target, date);
          const crossing = source.isOnBudget !== target.isOnBudget;
          let sourceCategory =
            crossing && source.isOnBudget ? row.categoryId : null;
          let targetCategory: string | null = null;
          if (dto.categoryId !== undefined) {
            assertCrossing(source, target);
            await checkCategory(ledger, dto.categoryId);
            if (source.isOnBudget) sourceCategory = dto.categoryId;
            else targetCategory = dto.categoryId;
          }
          const counterpart = await ledger.create({
            accountId: target.id,
            kind: 'TRANSFER',
            date,
            amount: -row.amount,
            categoryId: targetCategory,
            notes: row.notes,
            transferId: row.id,
          });
          const side = await ledger.update(row.id, {
            kind: 'TRANSFER',
            payeeId: null,
            categoryId: sourceCategory,
            transferId: counterpart.id,
          });
          return [side, counterpart];
        },
      );
    } catch (error) {
      if (error instanceof AccountMissingError) {
        if (error.ids.includes(targetId)) {
          throw unknownReference('accountId', 'UNKNOWN_ACCOUNT');
        }
        // The transaction's account was deleted, with it, meanwhile.
        throw unknownReference('transactionId', 'UNKNOWN_TRANSACTION');
      }
      throw translate(error);
    }
    return toPair(pair[0], pair[1]);
  }

  /**
   * Links two REGULAR transactions with opposite amounts as the sides of a
   * transfer (R8, TRF-10): they keep their dates and amounts, lose their payee
   * (D-72), keep a category only on the on-budget side of a crossing (D-71),
   * and share the notes of the one that has them; two different notes are
   * refused (D-146). Neither side is new, so neither can fall before its account's
   * starting balance (D-114 does not apply). The two rows are updated in
   * order of id.
   */
  async link(dto: LinkTransferDto): Promise<TransferPair> {
    const ids = dto.transactionIds.map((id) => id.toLowerCase());
    const accountIds: string[] = [];
    for (const [index, id] of ids.entries()) {
      const accounts = await this.transactions.accountsOf(id);
      if (!accounts) {
        throw unknownReference(
          `transactionIds.${index}`,
          'UNKNOWN_TRANSACTION',
        );
      }
      accountIds.push(accounts[0]);
    }
    if (accountIds[0] === accountIds[1]) {
      throw transferSameAccount('transactionIds');
    }
    let pair: [Transaction, Transaction];
    try {
      pair = await this.transactions.withLocked(
        accountIds,
        async (ledger, accounts) => {
          const rows: Transaction[] = [];
          for (const [index, id] of ids.entries()) {
            const row = await ledger.find(id);
            // Deleted while the lock was awaited.
            if (!row) {
              throw unknownReference(
                `transactionIds.${index}`,
                'UNKNOWN_TRANSACTION',
              );
            }
            if (row.kind !== 'REGULAR') {
              throw notTransferable(`transactionIds.${index}`, row.kind);
            }
            rows.push(row);
          }
          const [one, other] = rows;
          if (one.amount === 0 || one.amount + other.amount !== 0) {
            throw amountsNotOpposite();
          }
          // The sides share their notes (D-73): those of the one that has
          // them, never two different ones (D-146).
          if (one.notes && other.notes && one.notes !== other.notes) {
            throw notesDiffer();
          }
          const notes = one.notes ?? other.notes;
          const stateOf = (row: Transaction) =>
            accounts.find((account) => account.id === row.accountId)!;
          const crossing =
            stateOf(one).isOnBudget !== stateOf(other).isOnBudget;
          const sides = [one, other].sort((a, b) => a.id.localeCompare(b.id));
          const linked: Transaction[] = [];
          for (const [index, side] of sides.entries()) {
            const counterpart = sides[1 - index];
            linked.push(
              await ledger.update(side.id, {
                kind: 'TRANSFER',
                payeeId: null,
                categoryId:
                  crossing && stateOf(side).isOnBudget ? side.categoryId : null,
                transferId: counterpart.id,
                notes,
              }),
            );
          }
          return [linked[0], linked[1]];
        },
      );
    } catch (error) {
      if (error instanceof AccountMissingError) {
        // An account was deleted, with its transactions, meanwhile.
        const index = error.ids.includes(accountIds[0]) ? 0 : 1;
        throw unknownReference(
          `transactionIds.${index}`,
          'UNKNOWN_TRANSACTION',
        );
      }
      throw translate(error);
    }
    return toPair(pair[0], pair[1]);
  }
}

/**
 * 422 COUNTERPART_BEFORE_STARTING_BALANCE when the side generated on
 * `account` on `date` would fall before its starting balance (D-114).
 */
async function checkCounterpartDate(
  ledger: LockedLedger,
  account: AccountState,
  date: string,
): Promise<void> {
  const start = account.startingBalance.date;
  if (date < start) {
    throw counterpartBeforeStartingBalance(
      date,
      await ledger.accountName(account.id),
      start,
    );
  }
}

/**
 * 422 CATEGORY_NOT_ALLOWED unless the transfer crosses the on/off-budget
 * boundary: only then does a side carry a category (D-28, D-71).
 */
function assertCrossing(one: AccountState, other: AccountState): void {
  if (one.isOnBudget === other.isOnBudget) {
    throw categoryNotAllowed(
      'only a transfer between an on-budget and an off-budget account has a category, on its on-budget side (D-71)',
    );
  }
}

/** The response of a pair: `from` is the side with the negative amount. */
function toPair(one: Transaction, other: Transaction): TransferPair {
  const [from, to] = one.amount < 0 ? [one, other] : [other, one];
  return {
    from: toTransactionResponse(from, to.accountId),
    to: toTransactionResponse(to, from.accountId),
  };
}
