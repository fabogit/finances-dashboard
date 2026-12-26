import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  SerializeOptions,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CategoryErrorCode } from '../../common/api-error-codes.js';
import { pathIdSchema } from '../../common/id.schema.js';
import { ApiCategoryErrors } from './api-category-errors.decorator.js';
import { CategoriesService } from './categories.service.js';
import { createCategoryGroupSchema } from './dto/create-category-group.dto.js';
import type { CreateCategoryGroupDto } from './dto/create-category-group.dto.js';
import {
  categoryGroupResponseSchema,
  groupDeletionPreviewSchema,
  groupDeletionResultSchema,
} from './dto/category-response.dto.js';
import type {
  GroupDeletionPreview,
  GroupDeletionResult,
} from './dto/category-response.dto.js';
import { deletionRequestSchema } from './dto/deletion-request.dto.js';
import type { DeletionRequestDto } from './dto/deletion-request.dto.js';
import { updateCategoryGroupSchema } from './dto/update-category-group.dto.js';
import type { UpdateCategoryGroupDto } from './dto/update-category-group.dto.js';
import type { CategoryGroupResponse } from './dto/category-response.dto.js';

/** The category groups of the user, and the tree they make (categories.md). */
@ApiTags('Category groups')
@Controller('category-groups')
export class CategoryGroupsController {
  constructor(private readonly categories: CategoriesService) {}

  @Post()
  @ApiOperation({ summary: 'Create a category group' })
  @SerializeOptions({ schema: categoryGroupResponseSchema })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description: 'The group, with no categories',
    standardSchema: categoryGroupResponseSchema,
  })
  @ApiCategoryErrors(CategoryErrorCode.CATEGORY_GROUP_NAME_TAKEN)
  create(
    @Body({ schema: createCategoryGroupSchema }) dto: CreateCategoryGroupDto,
  ): Promise<CategoryGroupResponse> {
    return this.categories.createGroup(dto);
  }

  @Get()
  @ApiOperation({ summary: 'List the category groups with their categories' })
  @SerializeOptions({ schema: categoryGroupResponseSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'The tree: every group of the user with its categories, both by name ignoring case',
    standardSchema: categoryGroupResponseSchema,
    isArray: true,
  })
  tree(): Promise<CategoryGroupResponse[]> {
    return this.categories.tree();
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Rename a category group' })
  @SerializeOptions({ schema: categoryGroupResponseSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'The group with its categories; isIncome is refused with a 400 (D-142)',
    standardSchema: categoryGroupResponseSchema,
  })
  @ApiCategoryErrors(
    CategoryErrorCode.CATEGORY_GROUP_NOT_FOUND,
    CategoryErrorCode.CATEGORY_GROUP_NAME_TAKEN,
  )
  rename(
    @Param('id', { schema: pathIdSchema }) id: string,
    @Body({ schema: updateCategoryGroupSchema }) dto: UpdateCategoryGroupDto,
  ): Promise<CategoryGroupResponse> {
    return this.categories.renameGroup(id, dto);
  }

  @Post(':id/deletion/preview')
  @ApiOperation({ summary: 'Preview the deletion of a category group' })
  @HttpCode(HttpStatus.OK)
  @SerializeOptions({ schema: groupDeletionPreviewSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'What points to each category of the group and the sum, and what the confirmation would drop rather than move; nothing is written (D-77)',
    standardSchema: groupDeletionPreviewSchema,
  })
  @ApiCategoryErrors(
    CategoryErrorCode.CATEGORY_GROUP_NOT_FOUND,
    CategoryErrorCode.UNKNOWN_DELETION_TARGET,
    CategoryErrorCode.DELETION_TARGET_IN_GROUP,
    CategoryErrorCode.INCOME_SPENDING_MISMATCH,
  )
  previewDeletion(
    @Param('id', { schema: pathIdSchema }) id: string,
    @Body({ schema: deletionRequestSchema }) dto: DeletionRequestDto,
  ): Promise<GroupDeletionPreview> {
    return this.categories.previewGroupDeletion(id, dto);
  }

  @Post(':id/deletion')
  @ApiOperation({ summary: 'Delete a category group with its categories' })
  @HttpCode(HttpStatus.OK)
  @SerializeOptions({ schema: groupDeletionResultSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'The group and its categories are deleted, as one deletion of all of them with one target, in one database transaction. The counts of each category are those read just before the writes; the total is what the deletion did (D-77)',
    standardSchema: groupDeletionResultSchema,
  })
  @ApiCategoryErrors(
    CategoryErrorCode.CATEGORY_GROUP_NOT_FOUND,
    CategoryErrorCode.UNKNOWN_DELETION_TARGET,
    CategoryErrorCode.DELETION_TARGET_IN_GROUP,
    CategoryErrorCode.INCOME_SPENDING_MISMATCH,
    CategoryErrorCode.CATEGORY_BUSY,
  )
  confirmDeletion(
    @Param('id', { schema: pathIdSchema }) id: string,
    @Body({ schema: deletionRequestSchema }) dto: DeletionRequestDto,
  ): Promise<GroupDeletionResult> {
    return this.categories.confirmGroupDeletion(id, dto);
  }
}
