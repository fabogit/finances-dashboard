import { Injectable } from '@nestjs/common';
import { Transaction } from '@prisma/client';
import {
  AccountBusyError,
  AccountMissingError,
  accountBusy,
  dateBeforeStartingBalance,
} from '../accounts/accounts.errors.js';
import { CreateTransactionDto } from './dto/create-transaction.dto.js';
import { TransactionResponse } from './dto/transaction-response.dto.js';
import { toTransactionResponse } from './transaction.mapper.js';
import {
  categoryAllowed,
  categoryRefusal,
  payeeAllowed,
} from './transaction-rules.js';
import {
  categoryNotAllowed,
  payeeNotAllowed,
  transactionNotFound,
  unknownReference,
} from './transactions.errors.js';
import {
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
  constructor(private readonly transactions: TransactionsRepository) {}

  /** One transaction of the user. */
  async get(id: string): Promise<TransactionResponse> {
    const row = await this.transactions.findById(id);
    if (!row) throw transactionNotFound();
    return this.respond(row);
  }

  /**
   * Creates a `REGULAR` transaction (D-25), never dated before the starting
   * balance of its account (D-65, BAL-6), with a category only on an
   * on-budget account (D-96).
   */
  async create(dto: CreateTransactionDto): Promise<TransactionResponse> {
    let row: Transaction;
    try {
      row = await this.transactions.withLocked(
        [dto.accountId],
        async (ledger, [account]) => {
          const start = account.startingBalance.date;
          if (dto.date < start)
            throw dateBeforeStartingBalance(dto.date, start);
          if (dto.categoryId !== undefined) {
            if (!categoryAllowed('REGULAR', account.isOnBudget, null)) {
              throw categoryNotAllowed(
                categoryRefusal('REGULAR', account.isOnBudget),
              );
            }
            await checkCategory(ledger, dto.categoryId);
          }
          if (dto.payeeId !== undefined) await checkPayee(ledger, dto.payeeId);
          return ledger.create({
            accountId: dto.accountId,
            kind: 'REGULAR',
            date: dto.date,
            amount: dto.amount,
            categoryId: dto.categoryId,
            payeeId: dto.payeeId,
            notes: dto.notes,
          });
        },
      );
    } catch (error) {
      if (error instanceof AccountMissingError) {
        throw unknownReference('accountId', 'UNKNOWN_ACCOUNT');
      }
      throw translate(error);
    }
    return this.respond(row);
  }

  private async respond(row: Transaction): Promise<TransactionResponse> {
    const others = await this.transactions.transferAccounts([row]);
    return toTransactionResponse(
      row,
      row.transferId ? (others.get(row.transferId) ?? null) : null,
    );
  }
}

/** 422 UNKNOWN_CATEGORY unless the user has the category (D-143, CAT-1). */
export async function checkCategory(
  ledger: LockedLedger,
  categoryId: string,
): Promise<void> {
  if (!(await ledger.categoryExists(categoryId))) {
    throw unknownReference('categoryId', 'UNKNOWN_CATEGORY');
  }
}

/** 422 UNKNOWN_PAYEE unless the user has the payee (D-143). */
export async function checkPayee(
  ledger: LockedLedger,
  payeeId: string,
): Promise<void> {
  if (!(await ledger.payeeExists(payeeId))) {
    throw unknownReference('payeeId', 'UNKNOWN_PAYEE');
  }
}

/** Whether a payee may be on a transaction of this kind; 422 otherwise. */
export function assertPayeeAllowed(kind: Transaction['kind']): void {
  if (!payeeAllowed(kind)) {
    throw payeeNotAllowed(
      kind === 'TRANSFER'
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
