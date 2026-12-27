import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  SerializeOptions,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import {
  CategoryErrorCode,
  FilterErrorCode,
} from '../../common/api-error-codes.js';
import { pathIdSchema } from '../../common/id.schema.js';
import { ApiCategoryErrors } from './api-category-errors.decorator.js';
import { CategoriesService } from './categories.service.js';
import { createCategorySchema } from './dto/create-category.dto.js';
import type { CreateCategoryDto } from './dto/create-category.dto.js';
import {
  categoryDeletionPreviewSchema,
  categoryDeletionResultSchema,
  categoryResponseSchema,
} from './dto/category-response.dto.js';
import type {
  CategoryDeletionPreview,
  CategoryDeletionResult,
} from './dto/category-response.dto.js';
import { deletionRequestSchema } from './dto/deletion-request.dto.js';
import type { DeletionRequestDto } from './dto/deletion-request.dto.js';
import { updateCategorySchema } from './dto/update-category.dto.js';
import type { UpdateCategoryDto } from './dto/update-category.dto.js';
import type { CategoryResponse } from './dto/category-response.dto.js';

/** The categories of the user, inside their groups (categories.md). */
@ApiTags('Categories')
@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Post()
  @ApiOperation({ summary: 'Create a category in a group' })
  @SerializeOptions({ schema: categoryResponseSchema })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description: 'The category, in its group',
    standardSchema: categoryResponseSchema,
  })
  @ApiCategoryErrors(
    CategoryErrorCode.CATEGORY_NAME_TAKEN,
    FilterErrorCode.DB_FOREIGN_KEY,
    CategoryErrorCode.UNKNOWN_GROUP,
    CategoryErrorCode.EXPENSE_TYPE_ON_INCOME,
  )
  create(
    @Body({ schema: createCategorySchema }) dto: CreateCategoryDto,
  ): Promise<CategoryResponse> {
    return this.categories.createCategory(dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Rename, move or classify a category' })
  @SerializeOptions({ schema: categoryResponseSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'The category, renamed, moved or classified',
    standardSchema: categoryResponseSchema,
  })
  @ApiCategoryErrors(
    CategoryErrorCode.CATEGORY_NOT_FOUND,
    CategoryErrorCode.CATEGORY_NAME_TAKEN,
    CategoryErrorCode.UNKNOWN_GROUP,
    CategoryErrorCode.INCOME_SPENDING_MISMATCH,
    CategoryErrorCode.EXPENSE_TYPE_ON_INCOME,
    FilterErrorCode.DB_FOREIGN_KEY,
    CategoryErrorCode.CATEGORY_BUSY,
  )
  update(
    @Param('id', { schema: pathIdSchema }) id: string,
    @Body({ schema: updateCategorySchema }) dto: UpdateCategoryDto,
  ): Promise<CategoryResponse> {
    return this.categories.updateCategory(id, dto);
  }

  @Post(':id/deletion/preview')
  @ApiOperation({ summary: 'Preview the deletion of a category' })
  @HttpCode(HttpStatus.OK)
  @SerializeOptions({ schema: categoryDeletionPreviewSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'What points to the category, and what the confirmation would drop rather than move; nothing is written (D-29)',
    standardSchema: categoryDeletionPreviewSchema,
  })
  @ApiCategoryErrors(
    CategoryErrorCode.CATEGORY_NOT_FOUND,
    CategoryErrorCode.UNKNOWN_DELETION_TARGET,
    CategoryErrorCode.DELETION_TARGET_IS_SELF,
    CategoryErrorCode.INCOME_SPENDING_MISMATCH,
  )
  previewDeletion(
    @Param('id', { schema: pathIdSchema }) id: string,
    @Body({ schema: deletionRequestSchema }) dto: DeletionRequestDto,
  ): Promise<CategoryDeletionPreview> {
    return this.categories.previewCategoryDeletion(id, dto);
  }

  @Post(':id/deletion')
  @ApiOperation({
    summary:
      'Delete a category, with or without a target for what points to it',
  })
  @HttpCode(HttpStatus.OK)
  @SerializeOptions({ schema: categoryDeletionResultSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'The category and its monthly budgets are deleted. With a target, the transactions, payee defaults, rule actions and template mappings move to it; with none, the transactions and payee defaults become uncategorised and the rule actions and template mappings are removed. All in one database transaction; the counts are what the deletion did (D-29, D-76, D-95)',
    standardSchema: categoryDeletionResultSchema,
  })
  @ApiCategoryErrors(
    CategoryErrorCode.CATEGORY_NOT_FOUND,
    CategoryErrorCode.UNKNOWN_DELETION_TARGET,
    CategoryErrorCode.DELETION_TARGET_IS_SELF,
    CategoryErrorCode.INCOME_SPENDING_MISMATCH,
    CategoryErrorCode.CATEGORY_BUSY,
  )
  confirmDeletion(
    @Param('id', { schema: pathIdSchema }) id: string,
    @Body({ schema: deletionRequestSchema }) dto: DeletionRequestDto,
  ): Promise<CategoryDeletionResult> {
    return this.categories.confirmCategoryDeletion(id, dto);
  }
}
