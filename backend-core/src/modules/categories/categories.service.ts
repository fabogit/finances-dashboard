import { Injectable } from '@nestjs/common';
import { Category } from '@prisma/client';
import { toNameKey } from '../../common/name-key.js';
import {
  toCategoryGroupResponse,
  toCategoryResponse,
} from './category.mapper.js';
import {
  categoryGroupNotFound,
  categoryNotFound,
  categoryGroupNameTaken,
  CategoryGroupNameTakenError,
  categoryNameTaken,
  CategoryNameTakenError,
  expenseTypeOnIncome,
  groupNotFound,
  incomeSpendingMismatch,
} from './categories.errors.js';
import { CategoriesRepository } from './categories.repository.js';
import { CreateCategoryGroupDto } from './dto/create-category-group.dto.js';
import { CreateCategoryDto } from './dto/create-category.dto.js';
import { UpdateCategoryGroupDto } from './dto/update-category-group.dto.js';
import { UpdateCategoryDto } from './dto/update-category.dto.js';
import {
  CategoryGroupResponse,
  CategoryResponse,
} from './dto/category-response.dto.js';

/**
 * The rules of category groups and categories (categories.md): names unique
 * in their scope, two levels, income and spending kept apart, and a deletion
 * that previews its counts and then moves everything that points to the
 * category. Reads and writes go through the repository; errors leave as HTTP
 * exceptions with a stable code.
 */
@Injectable()
export class CategoriesService {
  constructor(private readonly categories: CategoriesRepository) {}

  /** Creates a group with no categories, on its side for good (D-74). */
  async createGroup(
    dto: CreateCategoryGroupDto,
  ): Promise<CategoryGroupResponse> {
    try {
      const group = await this.categories.createGroup({
        name: dto.name,
        nameKey: toNameKey(dto.name),
        isIncome: dto.isIncome,
      });
      return toCategoryGroupResponse(group, []);
    } catch (error) {
      throw translate(error);
    }
  }

  /** Renames a group; its side never changes (D-74). */
  async renameGroup(
    id: string,
    dto: UpdateCategoryGroupDto,
  ): Promise<CategoryGroupResponse> {
    const group = await this.categories.findGroup(id);
    if (!group) throw categoryGroupNotFound();
    // An empty body changes nothing, not even updatedAt.
    let renamed = group;
    if (dto.name !== undefined) {
      try {
        renamed = await this.categories.updateGroup(id, {
          name: dto.name,
          nameKey: toNameKey(dto.name),
        });
      } catch (error) {
        throw translate(error);
      }
    }
    return toCategoryGroupResponse(
      renamed,
      await this.categories.findCategoriesOf(id),
    );
  }

  /**
   * Creates a category in a group of the user (D-27): a category id in
   * `groupId` is not a group, so a third level cannot be written (CAT-2).
   */
  async createCategory(dto: CreateCategoryDto): Promise<CategoryResponse> {
    const group = await this.categories.findGroup(dto.groupId);
    if (!group) throw groupNotFound();
    if (dto.expenseType && group.isIncome) throw expenseTypeOnIncome();
    try {
      const category = await this.categories.createCategory({
        groupId: group.id,
        name: dto.name,
        nameKey: toNameKey(dto.name),
        expenseType: dto.expenseType ?? null,
      });
      return toCategoryResponse(category);
    } catch (error) {
      throw translate(error);
    }
  }

  /**
   * Renames a category, moves it to another group of the same side (D-74),
   * or sets or clears its 50/30/20 classification, only in a spending group
   * (D-62). Its transactions, budget amounts, payee defaults and rules follow
   * it unchanged, and a bootstrap category keeps its systemKey (CAT-8).
   */
  async updateCategory(
    id: string,
    dto: UpdateCategoryDto,
  ): Promise<CategoryResponse> {
    const category = await this.categories.findCategory(id);
    if (!category) throw categoryNotFound();
    // An empty body changes nothing, not even updatedAt.
    if (Object.keys(dto).length === 0) return toCategoryResponse(category);
    const from = await this.categories.findGroup(category.groupId);
    let to = from;
    if (dto.groupId !== undefined && dto.groupId !== category.groupId) {
      to = await this.categories.findGroup(dto.groupId);
      if (!to) throw groupNotFound();
      if (from?.isIncome !== to.isIncome) {
        throw incomeSpendingMismatch('groupId');
      }
    }
    const expenseType =
      dto.expenseType === undefined ? category.expenseType : dto.expenseType;
    if (expenseType !== null && to?.isIncome) throw expenseTypeOnIncome();
    try {
      return toCategoryResponse(
        await this.categories.updateCategory(id, {
          name: dto.name,
          nameKey: dto.name === undefined ? undefined : toNameKey(dto.name),
          groupId: dto.groupId,
          expenseType: dto.expenseType,
        }),
      );
    } catch (error) {
      throw translate(error);
    }
  }

  /** The tree: every group with its categories, both by name ignoring case. */
  async tree(): Promise<CategoryGroupResponse[]> {
    const [groups, categories] = await Promise.all([
      this.categories.findGroups(),
      this.categories.findCategories(),
    ]);
    const byGroup = new Map<string, Category[]>();
    for (const category of categories) {
      byGroup.set(category.groupId, [
        ...(byGroup.get(category.groupId) ?? []),
        category,
      ]);
    }
    return groups.map((group) =>
      toCategoryGroupResponse(group, byGroup.get(group.id) ?? []),
    );
  }
}

/** The HTTP answer to a domain error of the repository; anything else as it is. */
function translate(error: unknown): unknown {
  if (error instanceof CategoryGroupNameTakenError) {
    return categoryGroupNameTaken();
  }
  if (error instanceof CategoryNameTakenError) return categoryNameTaken();
  return error;
}
