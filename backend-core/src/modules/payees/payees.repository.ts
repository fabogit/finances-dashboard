import { Inject, Injectable } from '@nestjs/common';
import { Payee } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import {
  isRecordMissing,
  isUniqueConflict,
} from '../../common/prisma-errors.js';
import {
  isRowLockBusy,
  ROW_LOCK_TRANSACTION_OPTIONS,
  setLockTimeout,
} from '../../common/row-lock.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { MissingUserContextError } from '../../prisma/user-scope.js';
import { RequestContext } from '../../request-context/request-context.js';
import {
  PayeeBusyError,
  PayeeMissingError,
  PayeeNameTakenError,
} from './payees.errors.js';

/** The scoped client inside an interactive `$transaction`. */
type ScopedTransaction = Parameters<
  Parameters<PrismaService['$transaction']>[0]
>[0];

/** What creating a payee writes. */
export interface NewPayee {
  name: string;
  nameKey: string;
  defaultCategoryId: string | null;
}

/**
 * Payees in the database, the only class of the module that talks to Prisma:
 * it checks no request and throws no HTTP error. Every model query goes
 * through the scoped client (D-48).
 */
@Injectable()
export class PayeesRepository {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly cls: ClsService<RequestContext>,
  ) {}

  /** The user of the request context (D-128). */
  private userId(operation: string): string {
    const userId = this.cls.get('userId');
    if (!userId) throw new MissingUserContextError('Payee', operation);
    return userId;
  }

  /** Every payee of the user, by name ignoring case. */
  findAll(): Promise<Payee[]> {
    return this.prisma.payee.findMany({ orderBy: { nameKey: 'asc' } });
  }

  /** The payee, or null if the user has no payee with this id. */
  find(id: string): Promise<Payee | null> {
    return this.prisma.payee.findUnique({ where: { id } });
  }

  /** Whether the user has a category with this id. */
  async hasCategory(id: string): Promise<boolean> {
    return (await this.prisma.category.count({ where: { id } })) > 0;
  }

  /**
   * Throws PayeeNameTakenError when the name key is taken (D-110), and
   * PayeeBusyError as `update` does.
   */
  create(input: NewPayee): Promise<Payee> {
    const userId = this.userId('create');
    return this.writing((tx) =>
      tx.payee.create({ data: { userId, ...input } }),
    );
  }

  /**
   * Throws PayeeNameTakenError when the name key is taken (D-110),
   * PayeeMissingError when another write deleted the payee meanwhile, and
   * PayeeBusyError when it waited too long or the database aborted it. The
   * update takes the row of the payee, then its new default category through
   * the foreign key; the deletion of a group that holds the old default and
   * the new one takes them in the opposite order.
   */
  update(id: string, data: Partial<NewPayee>): Promise<Payee> {
    return this.writing((tx) => tx.payee.update({ where: { id }, data }));
  }

  /**
   * Runs `work` in an interactive transaction whose lock waits are bounded by
   * ROW_LOCK_TIMEOUT_MS, and turns what the database refuses into the errors
   * of the module.
   */
  private async writing<T>(
    work: (tx: ScopedTransaction) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw(setLockTimeout());
        return work(tx);
      }, ROW_LOCK_TRANSACTION_OPTIONS);
    } catch (error) {
      if (isUniqueConflict(error, 'Payee', 'userId, nameKey')) {
        throw new PayeeNameTakenError();
      }
      if (isRecordMissing(error)) throw new PayeeMissingError();
      if (isRowLockBusy(error)) throw new PayeeBusyError();
      throw error;
    }
  }
}
