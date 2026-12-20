import { Injectable } from '@nestjs/common';
import { Transaction } from '@prisma/client';
import { AccountState } from '../accounts/account-lock.js';
import {
  AccountMissingError,
  dateBeforeStartingBalance,
} from '../accounts/accounts.errors.js';
import { CreateTransferDto } from './dto/create-transfer.dto.js';
import { TransferPair } from './dto/transaction-response.dto.js';
import { toTransactionResponse } from './transaction.mapper.js';
import {
  categoryNotAllowed,
  counterpartBeforeStartingBalance,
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
