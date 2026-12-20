import { GoalStatus } from '@prisma/client';
import { toNameKey } from '../../src/common/name-key.js';
import { asUser, FIXED_USER_ID, LedgerApp } from './ledger.js';

/*
 * The data the examples of closing and deleting an account need that no
 * route writes yet: savings goals, which only #94 will create through the
 * API, written at the data level through the scoped client, as the issue asks.
 */

/**
 * Writes a savings goal on an account, as the user; an archived goal keeps
 * its account but leaves `activeAccountId` and `activeNameKey` null (D-107,
 * D-110). Answers its id.
 */
export function writeGoal(
  ledger: LedgerApp,
  input: {
    name: string;
    accountId: string;
    targetAmount?: number;
    status?: GoalStatus;
  },
  userId: string = FIXED_USER_ID,
): Promise<string> {
  const archived = input.status === 'ARCHIVED';
  const nameKey = toNameKey(input.name);
  return asUser(ledger, userId, async (prisma) => {
    const goal = await prisma.savingsGoal.create({
      data: {
        userId,
        name: input.name,
        nameKey,
        targetAmount: input.targetAmount ?? 100000,
        accountId: input.accountId,
        status: input.status ?? 'ACTIVE',
        activeAccountId: archived ? null : input.accountId,
        activeNameKey: archived ? null : nameKey,
      },
    });
    return goal.id;
  });
}

/** Moves a goal to another account, as the goals module will (#94). */
export function moveGoal(
  ledger: LedgerApp,
  goalId: string,
  accountId: string,
  userId: string = FIXED_USER_ID,
): Promise<void> {
  return asUser(ledger, userId, async (prisma) => {
    const goal = await prisma.savingsGoal.findUniqueOrThrow({
      where: { id: goalId },
      select: { activeAccountId: true },
    });
    await prisma.savingsGoal.update({
      where: { id: goalId },
      data: {
        accountId,
        activeAccountId: goal.activeAccountId === null ? null : accountId,
      },
    });
  });
}
