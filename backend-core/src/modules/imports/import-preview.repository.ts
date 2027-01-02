import { Inject, Injectable } from '@nestjs/common';
import { TransactionKind } from '@prisma/client';
import { fromDbDate } from '../../common/calendar-date.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { KnownPayee, RowAccount } from './preview/row-preview.js';

/** The account of a file. */
export interface ImportAccount extends RowAccount {
  isClosed: boolean;
  defaultImportTemplateId: string | null;
}

/**
 * What the preview of an import reads besides the templates and the rules. It
 * only reads, through the scoped client (D-48), and how much it asks does not
 * depend on the rows of the file.
 */
@Injectable()
export class ImportPreviewRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** The account with the date of its starting balance, or null if the user has no account with this id. */
  async account(id: string): Promise<ImportAccount | null> {
    const account = await this.prisma.account.findUnique({
      where: { id },
      select: {
        isOnBudget: true,
        closedAt: true,
        defaultImportTemplateId: true,
        transactions: {
          where: { kind: TransactionKind.STARTING_BALANCE },
          select: { date: true },
        },
      },
    });
    if (!account) return null;
    const [start] = account.transactions;
    // Every account is opened with one (D-65).
    if (!start) throw new Error(`Account ${id} has no starting balance`);
    return {
      id,
      isOnBudget: account.isOnBudget,
      isClosed: account.closedAt !== null,
      startingDate: fromDbDate(start.date),
      defaultImportTemplateId: account.defaultImportTemplateId,
    };
  }

  /** Every payee of the user. */
  payees(): Promise<KnownPayee[]> {
    return this.prisma.payee.findMany({
      select: { id: true, name: true, nameKey: true, defaultCategoryId: true },
    });
  }

  /** Those among `ids` that are categories of the user. */
  async categoryIds(ids: string[]): Promise<Set<string>> {
    const rows = await this.prisma.category.findMany({
      where: { id: { in: ids } },
      select: { id: true },
    });
    return new Set(rows.map(({ id }) => id));
  }
}
