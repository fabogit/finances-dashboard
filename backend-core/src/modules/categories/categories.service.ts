import { Injectable } from '@nestjs/common';
import { Category } from '@prisma/client';
import { toNameKey } from '../../common/name-key.js';
import { toCategoryGroupResponse } from './category.mapper.js';
import {
  categoryGroupNameTaken,
  CategoryGroupNameTakenError,
} from './categories.errors.js';
import { CategoriesRepository } from './categories.repository.js';
import { CreateCategoryGroupDto } from './dto/create-category-group.dto.js';
import { CategoryGroupResponse } from './dto/category-response.dto.js';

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
  return error;
}
