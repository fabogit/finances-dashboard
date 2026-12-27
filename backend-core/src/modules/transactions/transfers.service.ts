import { Injectable } from '@nestjs/common';
import { Transaction, TransactionKind } from '@prisma/client';
import { TransactionField } from './dto/transaction-fields.js';
import {
  AccountErrorCode,
  TransactionErrorCode,
} from '../../common/api-error-codes.js';
import { fromDbDate } from '../../common/calendar-date.js';
import {
  AccountMissingError,
  dateBeforeStartingBalance,
} from '../accounts/accounts.errors.js';
import { isValidCents } from '../../common/money.schema.js';
import { CreateTransferDto } from './dto/create-transfer.dto.js';
import { LinkTransferDto } from './dto/link-transfer.dto.js';
import { TransferFromTransactionDto } from './dto/transfer-from-transaction.dto.js';
import { TransferPair } from './dto/transaction-response.dto.js';
import {
  amountsNotOpposite,
  notesDiffer,
  notTransferable,
  transferAmountOutOfRange,
  transferAmountZero,
  transferSameAccount,
  unknownReference,
} from './transactions.errors.js';
import { TransactionsRepository } from './transactions.repository.js';
import { assertOpen, translate } from './transactions.service.js';
import {
  assertCrossing,
  checkCategory,
  checkCounterpartDate,
  toTransferPair,
  writeTransferPair,
} from './transfer-pair.js';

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
    if (dto.fromAccountId === dto.toAccountId) {
      throw transferSameAccount(TransactionField.TO_ACCOUNT);
    }
    let pair: [Transaction, Transaction];
    try {
      pair = await this.transactions.withLocked(
        [dto.fromAccountId, dto.toAccountId],
        async (ledger, [from, to]) => {
          await assertOpen(ledger, [from, to]);
          const fromStart = from.startingBalance.date;
          if (dto.date < fromStart) {
            throw dateBeforeStartingBalance(dto.date, fromStart);
          }
          await checkCounterpartDate(ledger, to, dto.date);
          return writeTransferPair(ledger, from, to, {
            amount: dto.amount,
            date: dto.date,
            categoryId: dto.categoryId,
            notes: dto.notes,
          });
        },
      );
    } catch (error) {
      if (error instanceof AccountMissingError) {
        const field = error.ids.includes(dto.fromAccountId)
          ? TransactionField.FROM_ACCOUNT
          : TransactionField.TO_ACCOUNT;
        throw unknownReference(field, AccountErrorCode.UNKNOWN_ACCOUNT);
      }
      throw translate(error);
    }
    return toTransferPair(pair[0], pair[1]);
  }

  /**
   * Turns a REGULAR transaction into the first side of a transfer
   * (transfers.md § Creating a transfer, D-145): it loses its payee
   * (D-72) and keeps its category only on the on-budget side of a crossing
   * (D-71); the counterpart gets the opposite amount, the same date and the
   * same notes on `accountId`, which must not open after that date (D-114).
   */
  async fromTransaction(
    dto: TransferFromTransactionDto,
  ): Promise<TransferPair> {
    const accountIds = await this.transactions.accountsOf(dto.transactionId);
    if (!accountIds) {
      throw unknownReference(
        TransactionField.TRANSACTION,
        TransactionErrorCode.UNKNOWN_TRANSACTION,
      );
    }
    const [sourceAccountId] = accountIds;
    const targetId = dto.accountId;
    if (sourceAccountId === targetId) {
      throw transferSameAccount(TransactionField.ACCOUNT);
    }
    let pair: [Transaction, Transaction];
    try {
      pair = await this.transactions.withLocked(
        [sourceAccountId, targetId],
        async (ledger, accounts) => {
          const row = await ledger.find(dto.transactionId);
          // Deleted, or moved to another account, while the lock was awaited.
          if (!row || row.accountId !== sourceAccountId) {
            throw unknownReference(
              TransactionField.TRANSACTION,
              TransactionErrorCode.UNKNOWN_TRANSACTION,
            );
          }
          await assertOpen(ledger, accounts);
          if (row.kind !== TransactionKind.REGULAR) {
            throw notTransferable(TransactionField.TRANSACTION, row.kind);
          }
          if (row.amount === 0)
            throw transferAmountZero(TransactionField.TRANSACTION);
          if (!isValidCents(-row.amount)) {
            throw transferAmountOutOfRange(TransactionField.TRANSACTION);
          }
          const source = accounts.find((a) => a.id === sourceAccountId)!;
          const target = accounts.find((a) => a.id === targetId)!;
          const date = fromDbDate(row.date);
          await checkCounterpartDate(
            ledger,
            target,
            date,
            TransactionField.ACCOUNT,
          );
          const isBudgetCrossing = source.isOnBudget !== target.isOnBudget;
          // `undefined` keeps the category as it is, `null` clears it. The one
          // read above is not written back: the account lock does not hold the
          // category, whose deletion may move the transaction meanwhile (D-141).
          let sourceCategory: string | null | undefined =
            isBudgetCrossing && source.isOnBudget ? undefined : null;
          let targetCategory: string | null = null;
          if (dto.categoryId !== undefined) {
            assertCrossing(source, target);
            await checkCategory(ledger, dto.categoryId);
            if (source.isOnBudget) sourceCategory = dto.categoryId;
            else targetCategory = dto.categoryId;
          }
          const counterpart = await ledger.create({
            accountId: target.id,
            kind: TransactionKind.TRANSFER,
            date,
            amount: -row.amount,
            categoryId: targetCategory,
            notes: row.notes,
            transferId: row.id,
          });
          const side = await ledger.update(row.id, {
            kind: TransactionKind.TRANSFER,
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
          throw unknownReference(
            TransactionField.ACCOUNT,
            AccountErrorCode.UNKNOWN_ACCOUNT,
          );
        }
        // The transaction's account was deleted, with it, meanwhile.
        throw unknownReference(
          TransactionField.TRANSACTION,
          TransactionErrorCode.UNKNOWN_TRANSACTION,
        );
      }
      throw translate(error);
    }
    return toTransferPair(pair[0], pair[1]);
  }

  /**
   * Links two REGULAR transactions with opposite amounts as the sides of a
   * transfer (D-73, TRF-10): they keep their dates and amounts, lose their payee
   * (D-72), keep a category only on the on-budget side of a crossing (D-71),
   * and share the notes of the one that has them; two different notes are
   * refused (D-146). Neither side is new, so neither can fall before its account's
   * starting balance (D-114 does not apply). The two rows are updated in
   * order of id.
   */
  async link(dto: LinkTransferDto): Promise<TransferPair> {
    const ids = dto.transactionIds;
    const accountIds: string[] = [];
    for (const [index, id] of ids.entries()) {
      const accounts = await this.transactions.accountsOf(id);
      if (!accounts) {
        throw unknownReference(
          `transactionIds.${index}`,
          TransactionErrorCode.UNKNOWN_TRANSACTION,
        );
      }
      accountIds.push(accounts[0]);
    }
    if (accountIds[0] === accountIds[1]) {
      throw transferSameAccount(TransactionField.TRANSACTIONS);
    }
    let pair: [Transaction, Transaction];
    try {
      pair = await this.transactions.withLocked(
        accountIds,
        async (ledger, accounts) => {
          await assertOpen(ledger, accounts);
          const rows: Transaction[] = [];
          for (const [index, id] of ids.entries()) {
            const row = await ledger.find(id);
            // Deleted while the lock was awaited.
            if (!row) {
              throw unknownReference(
                `transactionIds.${index}`,
                TransactionErrorCode.UNKNOWN_TRANSACTION,
              );
            }
            if (row.kind !== TransactionKind.REGULAR) {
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
          const isBudgetCrossing =
            stateOf(one).isOnBudget !== stateOf(other).isOnBudget;
          const sides = [one, other].sort((a, b) => a.id.localeCompare(b.id));
          const linked: Transaction[] = [];
          for (const [index, side] of sides.entries()) {
            const counterpart = sides[1 - index];
            linked.push(
              await ledger.update(side.id, {
                kind: TransactionKind.TRANSFER,
                payeeId: null,
                // `undefined` keeps it, as in `fromTransaction`.
                categoryId:
                  isBudgetCrossing && stateOf(side).isOnBudget
                    ? undefined
                    : null,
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
          TransactionErrorCode.UNKNOWN_TRANSACTION,
        );
      }
      throw translate(error);
    }
    return toTransferPair(pair[0], pair[1]);
  }
}
