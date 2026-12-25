import { Transaction } from '@prisma/client';
import { fromDbDate } from '../../common/calendar-date.js';
import { TransactionResponse } from './dto/transaction-response.dto.js';

/**
 * The response of a transaction, field by field: the `Date` of a `DATE`
 * column becomes `YYYY-MM-DD` and that of a `TIME` column `HH:MM:SS`, read
 * with the UTC getters (DM-1). `transferAccountId` is the account of the other
 * side, read by the repository for a whole page at once.
 */
export function toTransactionResponse(
  row: Transaction,
  transferAccountId: string | null,
): TransactionResponse {
  return {
    id: row.id,
    accountId: row.accountId,
    kind: row.kind,
    date: fromDbDate(row.date),
    time: row.time ? row.time.toISOString().slice(11, 19) : null,
    amount: row.amount,
    categoryId: row.categoryId,
    payeeId: row.payeeId,
    notes: row.notes,
    transferId: row.transferId,
    transferAccountId,
    description: row.description,
    importedPayee: row.importedPayee,
    bankCategory: row.bankCategory,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
