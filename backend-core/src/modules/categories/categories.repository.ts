import { Inject, Injectable } from '@nestjs/common';
import { Category, CategoryGroup, ExpenseType, Prisma } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import { uniqueFieldsOf } from '../../common/prisma-errors.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { MissingUserContextError } from '../../prisma/user-scope.js';
import { RequestContext } from '../../request-context/request-context.js';
import {
  CategoryGroupNameTakenError,
  CategoryNameTakenError,
} from './categories.errors.js';

/** What creating a group writes. */
export interface NewCategoryGroup {
  name: string;
  nameKey: string;
  isIncome: boolean;
}

/** What creating a category writes. */
export interface NewCategory {
  groupId: string;
  name: string;
  nameKey: string;
  expenseType: ExpenseType | null;
}

/**
 * Category groups and categories in the database. The only class of the
 * module that talks to Prisma: it holds no rule and throws no HTTP error.
 * Every model query goes through the scoped client, which adds the user of
 * the request context (D-48); a create names `userId` only because Prisma's
 * types ask for it, and the extension sets it anyway. Raw SQL, which the
 * extension does not see, reads the user from the context and filters on it
 * here, and each raw query has its own isolation test (D-130).
 */
@Injectable()
export class CategoriesRepository {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly cls: ClsService<RequestContext>,
  ) {}

  /** The user of the request context (D-128). */
  private userId(operation: string): string {
    const userId = this.cls.get('userId');
    if (!userId) throw new MissingUserContextError('Category', operation);
    return userId;
  }

  /** Throws CategoryGroupNameTakenError when the name key is taken (D-110). */
  async createGroup(input: NewCategoryGroup): Promise<CategoryGroup> {
    try {
      return await this.prisma.categoryGroup.create({
        data: { userId: this.userId('createGroup'), ...input },
      });
    } catch (error) {
      if (isUniqueConflict(error, 'CategoryGroup', 'userId, nameKey')) {
        throw new CategoryGroupNameTakenError();
      }
      throw error;
    }
  }

  /** The group, or null if the user has no group with this id. */
  findGroup(id: string): Promise<CategoryGroup | null> {
    return this.prisma.categoryGroup.findUnique({ where: { id } });
  }

  /**
   * Throws CategoryNameTakenError when the group already has the name key
   * (D-75, D-110).
   */
  async createCategory(input: NewCategory): Promise<Category> {
    try {
      return await this.prisma.category.create({
        data: { userId: this.userId('createCategory'), ...input },
      });
    } catch (error) {
      if (isCategoryNameConflict(error)) throw new CategoryNameTakenError();
      throw error;
    }
  }

  /** Throws CategoryGroupNameTakenError when the name key is taken (D-110). */
  async updateGroup(
    id: string,
    data: { name: string; nameKey: string },
  ): Promise<CategoryGroup> {
    try {
      return await this.prisma.categoryGroup.update({ where: { id }, data });
    } catch (error) {
      if (isUniqueConflict(error, 'CategoryGroup', 'userId, nameKey')) {
        throw new CategoryGroupNameTakenError();
      }
      throw error;
    }
  }

  /** The category, or null if the user has no category with this id. */
  findCategory(id: string): Promise<Category | null> {
    return this.prisma.category.findUnique({ where: { id } });
  }

  /**
   * Changes a category; throws CategoryNameTakenError when its group, the
   * new one if it moves, already has the name key (D-75, D-110).
   */
  async updateCategory(
    id: string,
    data: {
      name?: string;
      nameKey?: string;
      groupId?: string;
      expenseType?: ExpenseType | null;
    },
  ): Promise<Category> {
    try {
      return await this.prisma.category.update({ where: { id }, data });
    } catch (error) {
      if (isCategoryNameConflict(error)) throw new CategoryNameTakenError();
      throw error;
    }
  }

  /** The categories of a group, by name ignoring case. */
  findCategoriesOf(groupId: string): Promise<Category[]> {
    return this.prisma.category.findMany({
      where: { groupId },
      orderBy: { nameKey: 'asc' },
    });
  }

  /** Every group of the user, by name ignoring case. */
  findGroups(): Promise<CategoryGroup[]> {
    return this.prisma.categoryGroup.findMany({ orderBy: { nameKey: 'asc' } });
  }

  /** Every category of the user, by name ignoring case. */
  findCategories(): Promise<Category[]> {
    return this.prisma.category.findMany({ orderBy: { nameKey: 'asc' } });
  }
}

/** Whether a write failed on `(userId, groupId, nameKey)` of `Category`. */
function isCategoryNameConflict(error: unknown): boolean {
  return isUniqueConflict(error, 'Category', 'userId, groupId, nameKey');
}

/**
 * Whether a write failed on the unique constraint of `model` with `fields`
 * (P2002), read as the exception filter reads it.
 */
function isUniqueConflict(
  error: unknown,
  model: Prisma.ModelName,
  fields: string,
): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002' &&
    error.meta?.modelName === model &&
    uniqueFieldsOf(error) === fields
  );
}
