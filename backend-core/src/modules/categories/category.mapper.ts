import { Category, CategoryGroup } from '@prisma/client';
import {
  CategoryGroupResponse,
  CategoryResponse,
} from './dto/category-response.dto.js';

/** The response of a category, field by field rather than the row. */
export function toCategoryResponse(category: Category): CategoryResponse {
  return {
    id: category.id,
    groupId: category.groupId,
    name: category.name,
    expenseType: category.expenseType,
    systemKey: category.systemKey,
    createdAt: category.createdAt.toISOString(),
    updatedAt: category.updatedAt.toISOString(),
  };
}

/** The response of a group with its categories, in the order given. */
export function toCategoryGroupResponse(
  group: CategoryGroup,
  categories: Category[],
): CategoryGroupResponse {
  return {
    id: group.id,
    name: group.name,
    isIncome: group.isIncome,
    categories: categories.map(toCategoryResponse),
    createdAt: group.createdAt.toISOString(),
    updatedAt: group.updatedAt.toISOString(),
  };
}
