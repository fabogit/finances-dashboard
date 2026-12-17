import { Account } from '@prisma/client';
import { CalendarDate, fromDbDate } from '../../common/calendar-date.js';
import { AccountResponse } from './dto/account-response.dto.js';

/** The starting balance of an account: its amount and its date (D-65). */
export interface StartingBalance {
  amount: number;
  date: CalendarDate;
}

/**
 * The response of an account. Built field by field instead of returning the
 * row: the `Date` of a `DATE` column becomes `YYYY-MM-DD` here, since a Zod
 * transform in the response schema could not be documented by Swagger.
 */
export function toAccountResponse(
  account: Account,
  startingBalance: StartingBalance,
  balance: number,
): AccountResponse {
  return {
    id: account.id,
    name: account.name,
    type: account.type,
    isOnBudget: account.isOnBudget,
    currency: account.currency,
    institution: account.institution,
    defaultImportTemplateId: account.defaultImportTemplateId,
    closedAt: account.closedAt ? fromDbDate(account.closedAt) : null,
    startingBalance,
    balance,
    createdAt: account.createdAt.toISOString(),
    updatedAt: account.updatedAt.toISOString(),
  };
}
