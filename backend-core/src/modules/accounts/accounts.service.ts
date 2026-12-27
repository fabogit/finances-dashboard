import { Injectable } from '@nestjs/common';
import { Transaction, TransactionKind } from '@prisma/client';
import { AccountErrorCode } from '../../common/api-error-codes.js';
import { badRequest, conflict } from '../../common/api-exceptions.js';
import { CalendarDate, todayInTimeZone } from '../../common/calendar-date.js';
import { Clock } from '../../common/clock.js';
import { isValidCents } from '../../common/money.schema.js';
import {
  checkCategory,
  checkCounterpartDate,
  toTransferPair,
  transferSameAccount,
  unknownReference,
  writeTransferPair,
} from '../transactions/transfer-pair.js';
import { toNameKey } from '../../common/name-key.js';
import { toAccountResponse } from './account.mapper.js';
import {
  accountClosed,
  accountBusy,
  accountHasFutureTransactions,
  accountHasGoal,
  accountHasTransactions,
  closingBalanceOutOfRange,
  closingCategoryRequired,
  transferAccountRequired,
  AccountBusyError,
  AccountMissingError,
  CounterpartAccountsChangedError,
  AccountNameTakenError,
  accountNotFound,
  adjustmentOutOfRange,
  dateBeforeStartingBalance,
  DefaultTemplateMissingError,
  startingBalanceAfterTransaction,
  unknownDefaultImportTemplate,
} from './accounts.errors.js';
import {
  AccountsRepository,
  AccountWithBalance,
  AccountWithStart,
} from './accounts.repository.js';
import {
  AccountClosure,
  AccountResponse,
  BalanceAdjustmentResult,
  BalanceHistory,
  BalancePreview,
  BalanceResponse,
  ForcedDeletion,
} from './dto/account-response.dto.js';
import { BalanceHistoryQueryDto } from './dto/balance-history-query.dto.js';
import { CloseAccountDto } from './dto/close-account.dto.js';
import { SetBalanceDto } from './dto/set-balance.dto.js';
import { CreateAccountDto } from './dto/create-account.dto.js';
import { UpdateAccountDto } from './dto/update-account.dto.js';
import { UpdateStartingBalanceDto } from './dto/update-starting-balance.dto.js';

/** The field that names the account a closing moves the balance to. */
const TRANSFER_ACCOUNT_FIELD =
  'transferAccountId' satisfies keyof CloseAccountDto;

/**
 * The currency of every account: EUR is the only one in the MVP (D-07, D-59).
 * Not asked in the request, so it is set here.
 */
export const ACCOUNT_CURRENCY = 'EUR';

/**
 * The notes of the transfer that moves the balance of an account being
 * closed: the text Actual Budget writes, which the balances flow names (D-63).
 */
export const CLOSING_TRANSFER_NOTES = 'Closing account';

/**
 * The rules of accounts and balances (balances.md): what opening, editing and
 * setting a balance may do, and what "today" is. Reads and writes go through
 * the repository; errors leave as HTTP exceptions with a stable code.
 */
@Injectable()
export class AccountsService {
  constructor(
    private readonly accounts: AccountsRepository,
    private readonly clock: Clock,
  ) {}

  /**
   * Today in the user's time zone (D-30). A user who is not in the database
   * has no account either: 404 ACCOUNT_NOT_FOUND.
   */
  async today(): Promise<CalendarDate> {
    const today = await this.todayOfUser();
    if (today === null) throw accountNotFound();
    return today;
  }

  /** Today, or null before the seed creates the user (D-48). */
  private async todayOfUser(): Promise<CalendarDate | null> {
    const timeZone = await this.accounts.userTimeZone();
    return timeZone === null
      ? null
      : todayInTimeZone(timeZone, this.clock.now());
  }

  /** Opens an account with its starting balance (D-65). */
  async open(dto: CreateAccountDto): Promise<AccountResponse> {
    let created: AccountWithStart;
    try {
      created = await this.accounts.create({
        name: dto.name,
        nameKey: toNameKey(dto.name),
        type: dto.type,
        isOnBudget: dto.isOnBudget,
        currency: ACCOUNT_CURRENCY,
        institution: dto.institution ?? null,
        startingBalance: dto.startingBalance,
      });
    } catch (error) {
      throw translate(error);
    }
    return this.get(created.account.id);
  }

  /** Every account of the user with its current balance (D-66). */
  async list(): Promise<AccountResponse[]> {
    const today = await this.todayOfUser();
    if (today === null) return [];
    const all = await this.accounts.findAll(today);
    return all.map(({ account, startingBalance, balance }) =>
      toAccountResponse(account, startingBalance, balance),
    );
  }

  /** One account of the user with its current balance (D-66). */
  async get(id: string): Promise<AccountResponse> {
    const { account, startingBalance, balance } = await this.findWithBalance(
      id,
      await this.today(),
    );
    return toAccountResponse(account, startingBalance, balance);
  }

  /**
   * Changes the name, the type, the institution or the default import
   * template. Allowed on a closed account too: none of them moves its balance
   * (D-115).
   */
  async update(id: string, dto: UpdateAccountDto): Promise<AccountResponse> {
    // An empty body changes nothing, not even updatedAt.
    if (Object.keys(dto).length === 0) return this.get(id);
    await this.find(id);
    try {
      await this.accounts.update(id, {
        name: dto.name,
        nameKey: dto.name === undefined ? undefined : toNameKey(dto.name),
        type: dto.type,
        institution: dto.institution,
        defaultImportTemplateId: dto.defaultImportTemplateId,
      });
    } catch (error) {
      throw translate(error);
    }
    return this.get(id);
  }

  /**
   * Changes the amount or the date of the starting balance (D-65), under the
   * account lock: a transaction written at the same time cannot slip before
   * the new date. Refused on a closed account (D-115), and when the new date
   * falls after a transaction of the account.
   */
  async updateStartingBalance(
    id: string,
    dto: UpdateStartingBalanceDto,
  ): Promise<AccountResponse> {
    if (Object.keys(dto).length === 0) return this.get(id);
    try {
      await this.accounts.withLockedAccount(id, async (account) => {
        if (account.closedAt) throw accountClosed();
        if (dto.date !== undefined) {
          const earliest = await account.earliestTransactionBefore(dto.date);
          if (earliest) {
            throw startingBalanceAfterTransaction(earliest, dto.date);
          }
        }
        await account.updateStartingBalance(dto);
      });
    } catch (error) {
      throw translate(error);
    }
    return this.get(id);
  }

  /**
   * Closes an account (D-63, balances.md § Closing and deleting an account):
   * under the lock of the account and of the one its balance moves to, in one
   * query in order of id (D-139), so a transaction written meanwhile is either
   * in the balance moved or refused after the closure (D-115). A balance
   * other than 0 moves by a transfer dated today in the user's time zone,
   * with the notes "Closing account" and a category only on the on-budget
   * side of a crossing (D-71); the account it moves to must not open after
   * today (D-114). Refused for an account with a transaction after today,
   * whose balance would move again once closed. The references of the body
   * are checked even when there is nothing to move (D-143).
   */
  async close(id: string, dto: CloseAccountDto): Promise<AccountClosure> {
    const targetId = dto.transferAccountId;
    if (targetId === id) {
      throw transferSameAccount(TRANSFER_ACCOUNT_FIELD);
    }
    const today = await this.today();
    let pair: Awaited<ReturnType<typeof writeTransferPair>> | null;
    try {
      pair = await this.accounts.withLockedAccounts(
        targetId === undefined ? [id] : [id, targetId],
        async ([account, target]) => {
          if (account.closedAt) throw accountClosed();
          if (await account.hasTransactionsAfter(today)) {
            throw accountHasFutureTransactions(today);
          }
          const writer = account.pairWriter;
          if (dto.categoryId !== undefined) {
            await checkCategory(writer, dto.categoryId);
          }
          // No transaction after today: the balance today is the balance.
          const balance = await account.balanceAt(today);
          let written: [Transaction, Transaction] | null = null;
          if (balance !== 0) {
            if (!target) throw transferAccountRequired(balance);
            if (target.closedAt) {
              throw accountClosed(await writer.accountName(target.id));
            }
            if (
              account.state.isOnBudget &&
              !target.state.isOnBudget &&
              dto.categoryId === undefined
            ) {
              throw closingCategoryRequired();
            }
            if (!isValidCents(balance) || !isValidCents(-balance)) {
              throw closingBalanceOutOfRange(balance);
            }
            await checkCounterpartDate(
              writer,
              target.state,
              today,
              TRANSFER_ACCOUNT_FIELD,
            );
            // The side on the account being closed takes the opposite of its
            // balance: a negative balance makes it the positive side.
            const [from, to] =
              balance > 0
                ? [account.state, target.state]
                : [target.state, account.state];
            written = await writeTransferPair(writer, from, to, {
              amount: Math.abs(balance),
              date: today,
              categoryId: dto.categoryId,
              notes: CLOSING_TRANSFER_NOTES,
            });
          }
          await account.close(today);
          return written;
        },
      );
    } catch (error) {
      if (error instanceof AccountMissingError) {
        if (error.ids.includes(id)) throw accountNotFound();
        throw unknownReference(
          TRANSFER_ACCOUNT_FIELD,
          AccountErrorCode.UNKNOWN_ACCOUNT,
        );
      }
      throw translate(error);
    }
    return {
      account: await this.get(id),
      closingTransfer: pair && toTransferPair(pair[0], pair[1]),
    };
  }

  /**
   * Reopens a closed account (D-81): `closedAt` goes back to null, its
   * history is untouched, and it accepts transactions again. Under the
   * account lock, like the closure. An account that is open is answered as
   * it is, not even `updatedAt` changes: there is nothing different to ask,
   * while a second closure may name another account (balances.md).
   */
  async reopen(id: string): Promise<AccountResponse> {
    try {
      await this.accounts.withLockedAccount(id, async (account) => {
        if (account.closedAt) await account.reopen();
      });
    } catch (error) {
      throw translate(error);
    }
    return this.get(id);
  }

  /**
   * Deletes an account that has no transaction but a starting balance of 0,
   * with that starting balance, unless a savings goal uses it (D-106), under
   * the account lock, so that a
   * transaction written at the same time is either seen here or refused after
   * (D-63, D-139). Any other account is closed, or deleted by force: as in
   * Actual Budget, where a starting balance other than 0 is a transaction.
   */
  async remove(id: string): Promise<void> {
    try {
      await this.accounts.withLockedAccount(id, async (account) => {
        const goals = await account.goalNames();
        if (goals.length > 0) throw accountHasGoal(goals);
        if (account.startingBalance.amount !== 0) {
          throw accountHasTransactions();
        }
        if (await account.hasTransactions()) throw accountHasTransactions();
        await account.remove();
      });
    } catch (error) {
      throw translate(error);
    }
  }

  /**
   * What a forced deletion would do (D-80, balances.md § API), for the
   * warning the client shows first (BAL-12): read without the lock, it writes
   * nothing. Refused, like the deletion, for an account a savings goal uses
   * (D-106).
   */
  async previewForcedDeletion(id: string): Promise<ForcedDeletion> {
    await this.find(id);
    const goals = await this.accounts.goalNames(id);
    if (goals.length > 0) throw accountHasGoal(goals);
    return this.accounts.forcedDeletion(id);
  }

  /**
   * Deletes an account with its transactions (D-80): the other sides of its
   * transfers become REGULAR transactions on their accounts, open or closed
   * (D-147), and no balance moves. Under the lock of the account and of the
   * accounts of those other sides, in order of id (D-139): they are read
   * first, then again under the lock, and if one is not locked (a transfer
   * written meanwhile) or a locked one is gone, the deletion starts again
   * once, then answers ACCOUNT_BUSY, as a write on a transaction (D-144); a
   * transfer deleted meanwhile only leaves a lock unused.
   * Never for an account a savings goal uses (D-106).
   */
  async removeForced(id: string): Promise<ForcedDeletion> {
    for (let attempt = 0; ; attempt++) {
      const others = await this.accounts.counterpartAccountIds(id);
      try {
        return await this.accounts.withLockedAccounts(
          [id, ...others],
          async ([account]) => {
            const goals = await account.goalNames();
            if (goals.length > 0) throw accountHasGoal(goals);
            const deletion = await account.forcedDeletion();
            // A transfer gone meanwhile leaves a lock unused, which is
            // harmless; one written meanwhile has an account not locked.
            const hasUnlockedAccount = deletion.counterpartAccountIds.some(
              (other) => !others.includes(other),
            );
            if (hasUnlockedAccount) throw new CounterpartAccountsChangedError();
            await account.removeForced();
            return deletion;
          },
        );
      } catch (error) {
        const hasAccountSetChanged =
          error instanceof CounterpartAccountsChangedError ||
          (error instanceof AccountMissingError && !error.ids.includes(id));
        if (!hasAccountSetChanged) throw translate(error);
        if (attempt > 0) throw accountBusy();
      }
    }
  }

  /**
   * The difference between the balance asked for and the derived one at the
   * date (D-67). Writes nothing; allowed on a closed account. Refused when a
   * confirmation would be: before the starting balance (D-65), or past the
   * amount of a transaction.
   */
  async previewBalance(
    id: string,
    dto: SetBalanceDto,
  ): Promise<BalancePreview> {
    const date = dto.date ?? (await this.today());
    const { startingBalance, balance } = await this.findWithBalance(id, date);
    if (date < startingBalance.date) {
      throw dateBeforeStartingBalance(date, startingBalance.date);
    }
    return difference(id, date, balance, dto.balance);
  }

  /**
   * Sets the balance at the date (D-67): records the difference from the
   * derived balance as an `ADJUSTMENT` dated on that date, with no category,
   * or writes nothing when there is none (BAL-4). Under the account lock, so
   * two confirmations at the same time write one adjustment.
   */
  async setBalance(
    id: string,
    dto: SetBalanceDto,
  ): Promise<BalanceAdjustmentResult> {
    const date = dto.date ?? (await this.today());
    try {
      return await this.accounts.withLockedAccount(id, async (account) => {
        if (account.closedAt) throw accountClosed();
        if (date < account.startingBalance.date) {
          throw dateBeforeStartingBalance(date, account.startingBalance.date);
        }
        // Computed again under the lock, not taken from the preview: a second
        // confirmation reads the adjustment of the first and writes nothing.
        const preview = difference(
          id,
          date,
          await account.balanceAt(date),
          dto.balance,
        );
        const adjustment =
          preview.difference === 0
            ? null
            : await account.addAdjustment(preview.difference, date);
        return {
          ...preview,
          adjustment: adjustment && {
            ...adjustment,
            kind: TransactionKind.ADJUSTMENT,
          },
        };
      });
    } catch (error) {
      throw translate(error);
    }
  }

  /**
   * The balance history over a range: by default from the starting balance, or
   * from `to` if the starting balance is dated after it, to today. Before the
   * starting balance the balance is 0, as at a date (balances.md § Edge
   * cases).
   */
  async history(
    id: string,
    query: BalanceHistoryQueryDto,
  ): Promise<BalanceHistory> {
    const { startingBalance } = await this.find(id);
    const to = query.to ?? (await this.today());
    const from =
      query.from ?? (startingBalance.date <= to ? startingBalance.date : to);
    if (from > to) {
      // Only a default `to` (today) before an explicit `from`.
      throw badRequest(
        `to: must not be before from; without to, it is today, ${to}`,
      );
    }
    const points = await this.accounts.history(id, from, to);
    // The first point is always there: without it, the account was deleted
    // meanwhile.
    if (points.length === 0) throw accountNotFound();
    return { accountId: id, from, to, points };
  }

  /** The balance of an account at a date, today when none is given. */
  async balance(id: string, date?: CalendarDate): Promise<BalanceResponse> {
    const at = date ?? (await this.today());
    const { balance } = await this.findWithBalance(id, at);
    return { accountId: id, date: at, balance };
  }

  private async find(id: string): Promise<AccountWithStart> {
    const found = await this.accounts.findById(id);
    if (!found) throw accountNotFound();
    return found;
  }

  private async findWithBalance(
    id: string,
    date: CalendarDate,
  ): Promise<AccountWithBalance> {
    const found = await this.accounts.findWithBalance(id, date);
    if (!found) throw accountNotFound();
    return found;
  }
}

/** The difference to write; refused when it does not fit in an amount (D-59). */
function difference(
  accountId: string,
  date: CalendarDate,
  derivedBalance: number,
  balance: number,
): BalancePreview {
  const amount = balance - derivedBalance;
  if (!isValidCents(amount)) throw adjustmentOutOfRange(amount);
  return { accountId, date, derivedBalance, balance, difference: amount };
}

/** The HTTP answer to a domain error of the repository; anything else as it is. */
function translate(error: unknown): unknown {
  if (error instanceof AccountMissingError) return accountNotFound();
  if (error instanceof AccountBusyError) return accountBusy();
  if (error instanceof DefaultTemplateMissingError) {
    return unknownDefaultImportTemplate();
  }
  if (error instanceof AccountNameTakenError) {
    return conflict(
      'name: an account with this name already exists',
      AccountErrorCode.ACCOUNT_NAME_TAKEN,
    );
  }
  return error;
}
