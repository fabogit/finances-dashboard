import { TransactionKind } from '@prisma/client';

/*
 * Where a category and a payee may be, by the kind of the transaction and the
 * side of the budget its account is on. Pure functions: the service applies
 * them under the account lock, on the state it read there.
 */

/**
 * Whether a transaction may carry a category (D-69, D-71, D-96, data model
 * invariant 13): a `REGULAR` one of an on-budget account, or the on-budget
 * side of a `TRANSFER` whose other side is off-budget; never a
 * `STARTING_BALANCE` nor an `ADJUSTMENT`. `otherOnBudget` is the side of the
 * other account of a transfer, `null` for any other kind.
 */
export function categoryAllowed(
  kind: TransactionKind,
  onBudget: boolean,
  otherOnBudget: boolean | null,
): boolean {
  switch (kind) {
    case 'REGULAR':
      return onBudget;
    case 'TRANSFER':
      return onBudget && otherOnBudget === false;
    default:
      return false;
  }
}

/**
 * Why a category may not be where it was asked: the message of a 422
 * CATEGORY_NOT_ALLOWED, after the field.
 */
export function categoryRefusal(
  kind: TransactionKind,
  onBudget: boolean,
): string {
  if (kind === 'STARTING_BALANCE' || kind === 'ADJUSTMENT') {
    return `a ${kind} never has a category (D-69)`;
  }
  if (kind === 'TRANSFER') {
    return 'only the on-budget side of a transfer between an on-budget and an off-budget account has a category (D-71)';
  }
  return onBudget
    ? 'not allowed here'
    : 'a transaction of an off-budget account has no category (D-96)';
}

/**
 * Whether a transaction may have a payee: only a `REGULAR` one. A transfer
 * has none on either side (D-72); an adjustment is no payment (data model
 * § Transaction); the starting balance has none (D-65).
 */
export function payeeAllowed(kind: TransactionKind): boolean {
  return kind === 'REGULAR';
}

/**
 * Which balances an edit moves (D-115): a new amount moves the account of
 * the transaction and, on a side of a transfer, the other one, since the two
 * amounts stay opposite (D-73); a new date moves only the account of the
 * transaction, since the dates of the two sides are independent. A value
 * sent equal to the one the transaction has is no change. Category, payee,
 * notes and the conversion of an adjustment move nothing.
 */
export function balanceMovedByEdit(
  changes: { amount: boolean; date: boolean },
  transferSide: boolean,
): { own: boolean; other: boolean } {
  return {
    own: changes.amount || changes.date,
    other: transferSide && changes.amount,
  };
}
