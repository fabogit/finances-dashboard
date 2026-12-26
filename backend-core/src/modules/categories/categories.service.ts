import { Injectable } from '@nestjs/common';
import { Category, CategoryGroup } from '@prisma/client';
import { toNameKey } from '../../common/name-key.js';
import { WarningCode } from '../../common/warning-codes.js';
import {
  toCategoryGroupResponse,
  toCategoryResponse,
} from './category.mapper.js';
import {
  categoryGroupNotFound,
  categoryNotFound,
  categoryGroupNameTaken,
  CategoryGroupNameTakenError,
  categoryBusy,
  CategoryBusyError,
  CategoryGroupMissingError,
  CategoryMissingError,
  categoryNameTaken,
  CategoryNameTakenError,
  expenseTypeOnIncome,
  unknownGroup,
  incomeSpendingMismatch,
  deletionTargetInGroup,
  deletionTargetIsSelf,
  unknownDeletionTarget,
  CrossingField,
} from './categories.errors.js';
import {
  CategoriesRepository,
  CategorySide,
  NO_REFERENCES,
  ReferenceCounts,
} from './categories.repository.js';
import { DeletionRequestDto } from './dto/deletion-request.dto.js';
import { CreateCategoryGroupDto } from './dto/create-category-group.dto.js';
import { CreateCategoryDto } from './dto/create-category.dto.js';
import { UpdateCategoryGroupDto } from './dto/update-category-group.dto.js';
import { UpdateCategoryDto } from './dto/update-category.dto.js';
import {
  CategoryDeletionPreview,
  CategoryDeletionResult,
  GroupDeletionPreview,
  GroupDeletionResult,
  CategoryGroupResponse,
  CategoryResponse,
  DeletionWarning,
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

  /** Creates a group with no categories, on its side for good (D-142). */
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

  /** Renames a group; its side never changes (D-142). */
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
    if (!group) throw unknownGroup();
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
   * (D-142). Its transactions, budget amounts, payee defaults and rules
   * follow it unchanged, and a bootstrap category keeps its systemKey (CAT-8).
   */
  async updateCategory(
    id: string,
    dto: UpdateCategoryDto,
  ): Promise<CategoryResponse> {
    const category = await this.categories.findCategory(id);
    if (!category) throw categoryNotFound();
    // An empty body changes nothing, not even updatedAt.
    if (Object.keys(dto).length === 0) return toCategoryResponse(category);
    const from = await this.categories.findGroupOf(id);
    if (!from) throw categoryNotFound();
    let to: CategoryGroup | null = from;
    if (dto.groupId !== undefined && dto.groupId !== from.id) {
      to = await this.categories.findGroup(dto.groupId);
      if (!to) throw unknownGroup();
      if (from.isIncome !== to.isIncome) {
        throw incomeSpendingMismatch(CrossingField.GROUP);
      }
    }
    const expenseType =
      dto.expenseType === undefined ? category.expenseType : dto.expenseType;
    if (expenseType !== null && to.isIncome) throw expenseTypeOnIncome();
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

  /**
   * The preview of deleting a category: the counts of what points to it, and
   * what the confirmation would drop rather than move. Writes nothing
   * (D-29, CAT-4); refuses a target the confirmation would refuse.
   */
  async previewCategoryDeletion(
    id: string,
    dto: DeletionRequestDto,
  ): Promise<CategoryDeletionPreview> {
    const category = await this.categories.findCategorySide(id);
    if (!category) throw categoryNotFound();
    const target = await this.findTarget(dto.targetCategoryId);
    checkCategoryTarget(category, dto.targetCategoryId, target);
    const counts =
      (await this.categories.countReferences([id])).get(id) ?? NO_REFERENCES;
    return {
      categoryId: id,
      targetCategoryId: dto.targetCategoryId,
      counts,
      warnings: warningsOf(counts, dto.targetCategoryId),
    };
  }

  /**
   * Deletes a category (categories.md § Deleting a category): in one database
   * transaction, moves what points to it to the target, or with no target
   * uncategorises the transactions and payee defaults and removes the rule
   * actions and template mappings; deletes its monthly budgets, then the
   * category. Checks the target again, and answers what it actually moved,
   * not what the preview counted (D-29, D-76, D-95).
   */
  async confirmCategoryDeletion(
    id: string,
    dto: DeletionRequestDto,
  ): Promise<CategoryDeletionResult> {
    try {
      return await this.categories.withCategoryDeletion(
        id,
        dto.targetCategoryId,
        async (deletion) => {
          const [category] = deletion.categories;
          checkCategoryTarget(category, dto.targetCategoryId, deletion.target);
          const counts = await deletion.moveReferences(
            deletion.target?.id ?? null,
          );
          await deletion.deleteCategories();
          return {
            categoryId: category.id,
            targetCategoryId: deletion.target?.id ?? null,
            counts,
            warnings: warningsOf(counts, dto.targetCategoryId),
          };
        },
      );
    } catch (error) {
      throw translate(error);
    }
  }

  /**
   * The preview of deleting a group: one deletion of all its categories with
   * one target outside the group, the counts of each and their sum (D-77,
   * CAT-11). Writes nothing; an empty group has no categories.
   */
  async previewGroupDeletion(
    id: string,
    dto: DeletionRequestDto,
  ): Promise<GroupDeletionPreview> {
    const group = await this.categories.findGroup(id);
    if (!group) throw categoryGroupNotFound();
    const target = await this.findTarget(dto.targetCategoryId);
    checkGroupTarget(group, dto.targetCategoryId, target);
    const categories = await this.categories.findCategoriesOf(group.id);
    const counts = await this.categories.countReferences(
      categories.map((c) => c.id),
    );
    return groupDeletionOf(group.id, dto.targetCategoryId, categories, counts);
  }

  /**
   * Deletes a group: an empty one directly, one with categories as one
   * deletion of all of them, with one target outside the group, in one
   * database transaction (D-77). Answers what it actually moved.
   */
  async confirmGroupDeletion(
    id: string,
    dto: DeletionRequestDto,
  ): Promise<GroupDeletionResult> {
    try {
      return await this.categories.withGroupDeletion(
        id,
        dto.targetCategoryId,
        async (deletion) => {
          checkGroupTarget(
            deletion.group,
            dto.targetCategoryId,
            deletion.target,
          );
          const counts = await deletion.countReferences();
          const targetId = deletion.target?.id ?? null;
          const moved = await deletion.moveReferences(targetId);
          await deletion.deleteCategories();
          await deletion.deleteGroup();
          return {
            ...groupDeletionOf(
              deletion.group.id,
              targetId,
              deletion.categories,
              counts,
            ),
            counts: moved,
            warnings: warningsOf(moved, targetId),
          };
        },
      );
    } catch (error) {
      throw translate(error);
    }
  }

  /** The target of a deletion with its side; undefined when none is asked. */
  private async findTarget(
    targetId: string | null,
  ): Promise<CategorySide | null | undefined> {
    if (targetId === null) return undefined;
    return this.categories.findCategorySide(targetId);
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

/**
 * The rules of the target of a category deletion (categories.md § Deleting a
 * category): a category of the user, not the one being deleted, on the same
 * side of the income/spending line (D-74). `target` is the target as read,
 * null when missing, undefined when none was asked.
 */
function checkCategoryTarget(
  category: CategorySide,
  targetId: string | null,
  target: CategorySide | null | undefined,
): void {
  if (targetId === null) return;
  if (targetId === category.id) throw deletionTargetIsSelf();
  if (!target) throw unknownDeletionTarget();
  if (target.isIncome !== category.isIncome) {
    throw incomeSpendingMismatch(CrossingField.TARGET);
  }
}

/**
 * The rules of the target of a group deletion (D-77): a category of the user,
 * outside the group, on the group's side of the income/spending line (D-74).
 * Checked for an empty group too.
 */
function checkGroupTarget(
  group: CategoryGroup,
  targetId: string | null,
  target: CategorySide | null | undefined,
): void {
  if (targetId === null) return;
  if (!target) throw unknownDeletionTarget();
  if (target.groupId === group.id) throw deletionTargetInGroup();
  if (target.isIncome !== group.isIncome) {
    throw incomeSpendingMismatch(CrossingField.TARGET);
  }
}

/** The counts of a group deletion: each category's, and their sum. */
function groupDeletionOf(
  groupId: string,
  targetId: string | null,
  categories: { id: string; name: string }[],
  counts: Map<string, ReferenceCounts>,
): GroupDeletionPreview {
  const each = categories.map((c) => ({
    id: c.id,
    name: c.name,
    counts: counts.get(c.id) ?? NO_REFERENCES,
  }));
  const total = each.reduce<ReferenceCounts>(
    (sum, c) => ({
      transactions: sum.transactions + c.counts.transactions,
      monthlyBudgets: sum.monthlyBudgets + c.counts.monthlyBudgets,
      payees: sum.payees + c.counts.payees,
      ruleActions: sum.ruleActions + c.counts.ruleActions,
      templateMappings: sum.templateMappings + c.counts.templateMappings,
    }),
    NO_REFERENCES,
  );
  return {
    groupId,
    targetCategoryId: targetId,
    categories: each,
    counts: total,
    warnings: warningsOf(total, targetId),
  };
}

/** What a deletion drops rather than moves, when it drops something (CAT-4). */
function warningsOf(
  counts: ReferenceCounts,
  targetId: string | null,
): DeletionWarning[] {
  const warnings: DeletionWarning[] = [];
  if (counts.monthlyBudgets > 0)
    warnings.push(WarningCode.MONTHLY_BUDGETS_DELETED);
  if (targetId === null && counts.ruleActions > 0) {
    warnings.push(WarningCode.RULE_ACTIONS_REMOVED);
  }
  if (targetId === null && counts.templateMappings > 0) {
    warnings.push(WarningCode.TEMPLATE_MAPPINGS_REMOVED);
  }
  return warnings;
}

/** The HTTP answer to a domain error of the repository; anything else as it is. */
function translate(error: unknown): unknown {
  if (error instanceof CategoryGroupNameTakenError) {
    return categoryGroupNameTaken();
  }
  if (error instanceof CategoryNameTakenError) return categoryNameTaken();
  if (error instanceof CategoryMissingError) return categoryNotFound();
  if (error instanceof CategoryBusyError) return categoryBusy();
  if (error instanceof CategoryGroupMissingError) {
    return categoryGroupNotFound();
  }
  return error;
}
