import { Transaction, TransactionKind } from '@prisma/client';
import { TransactionField } from './dto/transaction-fields.js';
import { CategoryErrorCode } from '../../common/api-error-codes.js';
import { CalendarDate, toDbDate } from '../../common/calendar-date.js';
import type {
  AccountState,
  ScopedTransaction,
} from '../accounts/account-lock.js';
import { TransferPair } from './dto/transaction-response.dto.js';
import { toTransactionResponse } from './transaction.mapper.js';
import {
  categoryNotAllowed,
  counterpartBeforeStartingBalance,
  unknownReference,
  type TransactionErrorField,
} from './transactions.errors.js';
import type {
  NewTransaction,
  TransactionChange,
} from './transactions.repository.js';

/*
 * Writing the pair of a new transfer (transfers.md § The pair, § Category):
 * plain functions, no Nest provider, for every flow that records a transfer
 * under the lock of both accounts: by hand (TransfersService) and the closing
 * transfer of an account (#134, AccountsService). The accounts module imports
 * this file, not the transactions module, so the module graph stays one-way:
 * from accounts it imports only types, never an error, a service or a
 * repository (architecture § Backend core modules). What the closing
 * transfer answers with, and the errors it shares with a transfer by hand,
 * are re-exported here, so that this file stays the one way in.
 */

export {
  transferPairSchema,
  type TransferPair,
} from './dto/transaction-response.dto.js';
export {
  transferSameAccount,
  unknownReference,
} from './transactions.errors.js';

/**
 * The writes and reads a transfer needs, bound to the database transaction
 * that holds the lock of both accounts. The LockedLedger of the transactions
 * module is one; the accounts module builds its own on the same transaction.
 */
export interface PairWriter {
  create(row: NewTransaction): Promise<Transaction>;
  update(id: string, change: TransactionChange): Promise<Transaction>;
  /** Whether the user has a category with the id (a group's id is none, CAT-1). */
  isKnownCategory(id: string): Promise<boolean>;
  /** The name of a locked account, for a message that names it. */
  accountName(id: string): Promise<string>;
}

/**
 * The PairWriter on the database transaction that holds the lock of both
 * accounts, through the scoped client (D-48): the one mapping of a written
 * row, shared by the transactions module (its LockedLedger) and the closing
 * transfer of an account (#134), so that a field of `Transaction` is written
 * the same way by both. `userId` is the user of the context, named only
 * because Prisma's types ask for it.
 */
export function pairWriterOn(
  tx: ScopedTransaction,
  userId: string,
): PairWriter {
  return {
    create: (row) =>
      tx.transaction.create({
        data: {
          userId,
          accountId: row.accountId,
          kind: row.kind,
          date: toDbDate(row.date),
          amount: row.amount,
          categoryId: row.categoryId ?? null,
          payeeId: row.payeeId ?? null,
          notes: row.notes ?? null,
          transferId: row.transferId ?? null,
        },
      }),
    update: (id, change) =>
      tx.transaction.update({
        where: { id },
        data: {
          kind: change.kind,
          date: change.date === undefined ? undefined : toDbDate(change.date),
          amount: change.amount,
          categoryId: change.categoryId,
          payeeId: change.payeeId,
          notes: change.notes,
          transferId: change.transferId,
        },
      }),
    isKnownCategory: async (id) =>
      (await tx.category.findUnique({
        where: { id },
        select: { id: true },
      })) !== null,
    accountName: async (id) =>
      (
        await tx.account.findUniqueOrThrow({
          where: { id },
          select: { name: true },
        })
      ).name,
  };
}

/** A transfer to record: `amount` cents leave `from` and reach `to`. */
export interface NewTransfer {
  /** Greater than zero: `from` gets the negative side, `to` the positive one. */
  amount: number;
  date: CalendarDate;
  /** Goes on the on-budget side of a transfer that crosses the boundary (D-71). */
  categoryId?: string;
  notes?: string | null;
}

/**
 * Writes the two `TRANSFER` sides of a new transfer on the same date, with
 * opposite amounts and the same notes, each pointing to the other (D-70), no
 * payee (D-72), and the category, if any, on the on-budget side of a transfer
 * that crosses the on/off-budget boundary (D-71): `422 CATEGORY_NOT_ALLOWED`
 * on any other, `422 UNKNOWN_CATEGORY` for a category the user does not have.
 * Two creates and an update, never a nested write (D-130). The dates against
 * the starting balances are the caller's: which side is generated depends on
 * the flow (D-65, D-114, checkCounterpartDate). Answers `[from, to]`.
 */
export async function writeTransferPair(
  writer: PairWriter,
  from: AccountState,
  to: AccountState,
  transfer: NewTransfer,
): Promise<[Transaction, Transaction]> {
  let fromCategory: string | null = null;
  let toCategory: string | null = null;
  if (transfer.categoryId !== undefined) {
    assertCrossing(from, to);
    await checkCategory(writer, transfer.categoryId);
    if (from.isOnBudget) fromCategory = transfer.categoryId;
    else toCategory = transfer.categoryId;
  }
  const source = await writer.create({
    accountId: from.id,
    kind: TransactionKind.TRANSFER,
    date: transfer.date,
    amount: -transfer.amount,
    categoryId: fromCategory,
    notes: transfer.notes,
  });
  const destination = await writer.create({
    accountId: to.id,
    kind: TransactionKind.TRANSFER,
    date: transfer.date,
    amount: transfer.amount,
    categoryId: toCategory,
    notes: transfer.notes,
    transferId: source.id,
  });
  const linked = await writer.update(source.id, {
    transferId: destination.id,
  });
  return [linked, destination];
}

/** 422 UNKNOWN_CATEGORY unless the user has the category (D-143, CAT-1). */
export async function checkCategory(
  writer: Pick<PairWriter, 'isKnownCategory'>,
  categoryId: string,
): Promise<void> {
  if (!(await writer.isKnownCategory(categoryId))) {
    throw unknownReference(
      TransactionField.CATEGORY,
      CategoryErrorCode.UNKNOWN_CATEGORY,
    );
  }
}

/**
 * 422 COUNTERPART_BEFORE_STARTING_BALANCE when the side generated on
 * `account` on `date` would fall before its starting balance (D-114).
 */
export async function checkCounterpartDate(
  writer: Pick<PairWriter, 'accountName'>,
  account: AccountState,
  date: CalendarDate,
  /** The field the message names: the date given, or the account chosen. */
  field: TransactionErrorField = TransactionField.DATE,
): Promise<void> {
  const start = account.startingBalance.date;
  if (date < start) {
    throw counterpartBeforeStartingBalance(
      date,
      await writer.accountName(account.id),
      start,
      field,
    );
  }
}

/** The response of a pair: `from` is the side with the negative amount. */
export function toTransferPair(
  one: Transaction,
  other: Transaction,
): TransferPair {
  const [from, to] = one.amount < 0 ? [one, other] : [other, one];
  return {
    from: toTransactionResponse(from, to.accountId),
    to: toTransactionResponse(to, from.accountId),
  };
}

/**
 * 422 CATEGORY_NOT_ALLOWED unless the transfer crosses the on/off-budget
 * boundary: only then does a side carry a category (D-28, D-71).
 */
export function assertCrossing(one: AccountState, other: AccountState): void {
  if (one.isOnBudget === other.isOnBudget) {
    throw categoryNotAllowed(
      'only a transfer between an on-budget and an off-budget account has a category, on its on-budget side (D-71)',
    );
  }
}
