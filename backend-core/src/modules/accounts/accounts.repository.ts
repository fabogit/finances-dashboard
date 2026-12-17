import { Inject, Injectable } from '@nestjs/common';
import { Account, AccountType, Prisma } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import {
  CalendarDate,
  fromDbDate,
  toDbDate,
} from '../../common/calendar-date.js';
import { sumToCents } from '../../common/money.schema.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { MissingUserContextError } from '../../prisma/user-scope.js';
import { RequestContext } from '../../request-context/request-context.js';
import { StartingBalance } from './account.mapper.js';
import { AccountNameTakenError } from './accounts.errors.js';

/** An account with its starting balance. */
export interface AccountWithStart {
  account: Account;
  startingBalance: StartingBalance;
}

/** What opening an account writes. */
export interface NewAccount {
  name: string;
  nameKey: string;
  type: AccountType;
  isOnBudget: boolean;
  currency: string;
  institution: string | null;
  startingBalance: StartingBalance;
}

/**
 * The accounts and their balances in the database. The only class of the
 * module that talks to Prisma: it holds no rule and throws no HTTP error.
 * Every model query goes through the scoped client, which adds the user of
 * the request context (D-48); a create names `userId` only because Prisma's
 * types ask for it, and the extension sets it anyway. Raw SQL, which the
 * extension does not see, reads the user from the context and filters on it
 * here, and each raw query has its own isolation test (D-130).
 */
@Injectable()
export class AccountsRepository {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly cls: ClsService<RequestContext>,
  ) {}

  /** The user of the request context (D-128). */
  private userId(operation: string): string {
    const userId = this.cls.get('userId');
    if (!userId) throw new MissingUserContextError('Account', operation);
    return userId;
  }

  /** The time zone of the user, which decides "today" (D-30). */
  async userTimeZone(): Promise<string> {
    // The extension limits `User` to the row of the user in the context (D-136).
    const user = await this.prisma.user.findFirstOrThrow({
      select: { timeZone: true },
    });
    return user.timeZone;
  }

  /**
   * Writes the account and its `STARTING_BALANCE` transaction in one database
   * transaction, with no category and no payee (D-65, D-69). Two creates, not
   * a nested one, which the extension refuses (D-130). Throws
   * `AccountNameTakenError` when the name key is taken (D-110).
   */
  async create(input: NewAccount): Promise<AccountWithStart> {
    const userId = this.userId('create');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const account = await tx.account.create({
          data: {
            userId,
            name: input.name,
            nameKey: input.nameKey,
            type: input.type,
            isOnBudget: input.isOnBudget,
            currency: input.currency,
            institution: input.institution,
          },
        });
        const start = await tx.transaction.create({
          data: {
            userId,
            accountId: account.id,
            kind: 'STARTING_BALANCE',
            date: toDbDate(input.startingBalance.date),
            amount: input.startingBalance.amount,
          },
        });
        return {
          account,
          startingBalance: {
            amount: start.amount,
            date: fromDbDate(start.date),
          },
        };
      });
    } catch (error) {
      if (isNameKeyConflict(error)) throw new AccountNameTakenError();
      throw error;
    }
  }

  /**
   * Changes the descriptive fields of an account the user has. Throws
   * `AccountNameTakenError` when the new name key is taken (D-110).
   */
  async update(
    id: string,
    data: {
      name?: string;
      nameKey?: string;
      type?: AccountType;
      institution?: string | null;
    },
  ): Promise<void> {
    try {
      await this.prisma.account.update({ where: { id }, data });
    } catch (error) {
      if (isNameKeyConflict(error)) throw new AccountNameTakenError();
      throw error;
    }
  }

  /** The account with its starting balance, or null if the user has no such account. */
  async findById(id: string): Promise<AccountWithStart | null> {
    const account = await this.prisma.account.findUnique({ where: { id } });
    if (!account) return null;
    const start = await this.prisma.transaction.findFirstOrThrow({
      where: { accountId: id, kind: 'STARTING_BALANCE' },
      select: { amount: true, date: true },
    });
    return {
      account,
      startingBalance: { amount: start.amount, date: fromDbDate(start.date) },
    };
  }

  /** Every account of the user, by name ignoring case, with its starting balance. */
  async findAll(): Promise<AccountWithStart[]> {
    const accounts = await this.prisma.account.findMany({
      orderBy: { nameKey: 'asc' },
    });
    const starts = await this.prisma.transaction.findMany({
      where: { kind: 'STARTING_BALANCE' },
      select: { accountId: true, amount: true, date: true },
    });
    const startOf = new Map(
      starts.map((s) => [
        s.accountId,
        { amount: s.amount, date: fromDbDate(s.date) },
      ]),
    );
    return accounts.map((account) => {
      const startingBalance = startOf.get(account.id);
      if (!startingBalance) {
        throw new Error(`Account ${account.id} has no starting balance`);
      }
      return { account, startingBalance };
    });
  }

  /**
   * The balance of every account of the user at a date, by account id; an
   * account with no transaction up to that date is missing (its balance is 0).
   */
  async balancesAt(date: CalendarDate): Promise<Map<string, number>> {
    const sums = await this.prisma.transaction.groupBy({
      by: ['accountId'],
      where: { date: { lte: toDbDate(date) } },
      _sum: { amount: true },
    });
    return new Map(sums.map((s) => [s.accountId, sumToCents(s._sum.amount)]));
  }

  /**
   * The balance of an account at a date: the sum of its transactions dated up
   * to that date, of every kind (balances.md § Balance at a date).
   */
  async balanceAt(accountId: string, date: CalendarDate): Promise<number> {
    const result = await this.prisma.transaction.aggregate({
      where: { accountId, date: { lte: toDbDate(date) } },
      _sum: { amount: true },
    });
    return sumToCents(result._sum.amount);
  }
}

/**
 * Whether a write failed on the unique name key of `Account` (P2002). The
 * driver adapter names the index, not the fields: Prisma calls it
 * `Account_userId_nameKey_key`.
 */
function isNameKeyConflict(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (error.code !== 'P2002' || error.meta?.modelName !== 'Account') {
    return false;
  }
  const cause = (
    error.meta.driverAdapterError as
      | { cause?: { constraint?: { fields?: unknown; index?: unknown } } }
      | undefined
  )?.cause?.constraint;
  return (
    (Array.isArray(cause?.fields) && cause.fields.includes('nameKey')) ||
    cause?.index === 'Account_userId_nameKey_key'
  );
}
