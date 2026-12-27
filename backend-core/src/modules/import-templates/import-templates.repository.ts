import { Inject, Injectable } from '@nestjs/common';
import { ImportTemplate, Prisma } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import {
  isForeignKeyViolation,
  isUniqueConflict,
  USER_NAME_KEY_FIELDS,
} from '../../common/prisma-errors.js';
import {
  isRowLockBusy,
  ROW_LOCK_TRANSACTION_OPTIONS,
  setLockTimeout,
} from '../../common/row-lock.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { MissingUserContextError } from '../../prisma/user-scope.js';
import { RequestContext } from '../../request-context/request-context.js';
import { ScopedTransaction, shareCategories } from '../payees/payee-lock.js';
import type {
  CategoryMapping,
  TemplateWithMappings,
} from './import-template.mapper.js';
import type { ImportColumns } from './import-columns.js';
import {
  MappedCategoryMissingError,
  TemplateBusyError,
  TemplateMissingError,
  TemplateNameTakenError,
} from './import-templates.errors.js';
import { lockAccountsOf, lockTemplate } from './template-lock.js';

/** What a template holds besides its mappings, as a write gives it. */
export interface TemplateData extends Omit<
  ImportTemplate,
  'id' | 'userId' | 'columns' | 'createdAt' | 'updatedAt'
> {
  columns: ImportColumns;
}

/** How many times a deletion runs: it starts over once, as the other writes do (D-144). */
const DELETION_ATTEMPTS = 2;

/** A template is always read with its mappings. */
const WITH_MAPPINGS = {
  categoryMappings: { select: { bankCategory: true, categoryId: true } },
} as const satisfies Prisma.ImportTemplateInclude;

/**
 * Import templates in the database, the only class of the module that talks
 * to Prisma: it checks no request and throws no HTTP error. Every model query
 * goes through the scoped client (D-48); raw SQL, which the extension does not
 * see, reads the user from the context and filters on it, and each raw query
 * has its own isolation test (D-130).
 */
@Injectable()
export class ImportTemplatesRepository {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly cls: ClsService<RequestContext>,
  ) {}

  /** The user of the request context (D-128). */
  private userId(operation: string): string {
    const userId = this.cls.get('userId');
    if (!userId) {
      throw new MissingUserContextError(
        Prisma.ModelName.ImportTemplate,
        operation,
      );
    }
    return userId;
  }

  /** Every template of the user, by name ignoring case. */
  findAll(): Promise<TemplateWithMappings[]> {
    return this.prisma.importTemplate.findMany({
      orderBy: { nameKey: 'asc' },
      include: WITH_MAPPINGS,
    });
  }

  /**
   * Writes a template with its mappings. Throws TemplateNameTakenError when
   * the name key is taken (D-110), MappedCategoryMissingError when the user
   * does not have the category of a mapping, and TemplateBusyError when it
   * waited too long.
   */
  create(
    data: TemplateData,
    mappings: CategoryMapping[],
  ): Promise<TemplateWithMappings> {
    const userId = this.userId('create');
    return this.writing(async (tx) => {
      await holdCategoriesOf(tx, userId, mappings);
      const { id } = await tx.importTemplate.create({
        data: { userId, ...data },
        select: { id: true },
      });
      await writeMappings(tx, userId, id, mappings);
      return read(tx, id);
    });
  }

  /** The template, or null if the user has no template with this id. */
  find(id: string): Promise<TemplateWithMappings | null> {
    return this.prisma.importTemplate.findUnique({
      where: { id },
      include: WITH_MAPPINGS,
    });
  }

  /**
   * Changes a template under its lock: `check` receives it as it is then, and
   * refuses the change by throwing. `mappings` replaces every mapping; left
   * out, they stay. Throws as `create` does, and TemplateMissingError when the
   * user has no such template.
   */
  update(
    id: string,
    data: Partial<TemplateData>,
    mappings: CategoryMapping[] | undefined,
    check: (saved: TemplateWithMappings) => void,
  ): Promise<TemplateWithMappings> {
    const userId = this.userId('update');
    return this.writing(async (tx) => {
      await holdCategoriesOf(tx, userId, mappings ?? []);
      await lockTemplate(tx, userId, id);
      check(await read(tx, id));
      if (mappings !== undefined) {
        await tx.importTemplateCategoryMapping.deleteMany({
          where: { templateId: id },
        });
        await writeMappings(tx, userId, id, mappings);
      }
      await tx.importTemplate.update({ where: { id }, data });
      return read(tx, id);
    });
  }

  /**
   * Deletes a template with its mappings, and clears it from the accounts that
   * use it as default (D-127), in one database transaction. An account that
   * chose it meanwhile refuses the deletion through its foreign key: it then
   * starts over, once, and finds that account. Throws TemplateMissingError
   * when the user has no such template, and TemplateBusyError when a wait runs
   * out, or an account chose it twice.
   */
  async delete(id: string): Promise<void> {
    const userId = this.userId('delete');
    for (let attempt = 0; attempt < DELETION_ATTEMPTS; attempt++) {
      try {
        return await this.writing(async (tx) => {
          await lockAccountsOf(tx, userId, id);
          await tx.account.updateMany({
            where: { defaultImportTemplateId: id },
            data: { defaultImportTemplateId: null },
          });
          const { count } = await tx.importTemplate.deleteMany({
            where: { id },
          });
          if (count === 0) throw new TemplateMissingError();
        });
      } catch (error) {
        if (!isForeignKeyViolation(error)) throw error;
      }
    }
    throw new TemplateBusyError();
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
      if (
        isUniqueConflict(
          error,
          Prisma.ModelName.ImportTemplate,
          USER_NAME_KEY_FIELDS,
        )
      ) {
        throw new TemplateNameTakenError();
      }
      if (isRowLockBusy(error)) throw new TemplateBusyError();
      throw error;
    }
  }
}

function read(
  tx: ScopedTransaction,
  id: string,
): Promise<TemplateWithMappings> {
  return tx.importTemplate.findUniqueOrThrow({
    where: { id },
    include: WITH_MAPPINGS,
  });
}

/**
 * Locks the categories of the mappings until the transaction ends, before any
 * row of a template: the deletion of a category locks it and then changes the
 * mappings on it, so a write that took them in the opposite order would
 * deadlock with it, and one that took no lock could lose a mapping (D-141).
 */
async function holdCategoriesOf(
  tx: ScopedTransaction,
  userId: string,
  mappings: CategoryMapping[],
): Promise<void> {
  const ids = new Set(mappings.map(({ categoryId }) => categoryId));
  const found = await shareCategories(tx, userId, [...ids]);
  const missing = mappings.findIndex(
    ({ categoryId }) => !found.has(categoryId),
  );
  if (missing !== -1) throw new MappedCategoryMissingError(missing);
}

async function writeMappings(
  tx: ScopedTransaction,
  userId: string,
  templateId: string,
  mappings: CategoryMapping[],
): Promise<void> {
  await tx.importTemplateCategoryMapping.createMany({
    data: mappings.map(({ bankCategory, categoryId }) => ({
      userId,
      templateId,
      bankCategory,
      categoryId,
    })),
  });
}
