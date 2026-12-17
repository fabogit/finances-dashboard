import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Param,
  Patch,
  Post,
  SerializeOptions,
} from '@nestjs/common';
import { ApiResponse, ApiTags } from '@nestjs/swagger';
import { ApiCategoryErrors } from './api-category-errors.decorator.js';
import { CategoriesService } from './categories.service.js';
import { createCategoryGroupSchema } from './dto/create-category-group.dto.js';
import type { CreateCategoryGroupDto } from './dto/create-category-group.dto.js';
import { idSchema } from './dto/category-fields.js';
import { categoryGroupResponseSchema } from './dto/category-response.dto.js';
import { updateCategoryGroupSchema } from './dto/update-category-group.dto.js';
import type { UpdateCategoryGroupDto } from './dto/update-category-group.dto.js';
import type { CategoryGroupResponse } from './dto/category-response.dto.js';

/** The category groups of the user, and the tree they make (categories.md). */
@ApiTags('Category groups')
@Controller('category-groups')
export class CategoryGroupsController {
  constructor(private readonly categories: CategoriesService) {}

  @Post()
  @SerializeOptions({ schema: categoryGroupResponseSchema })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description: 'The group, with no categories',
    standardSchema: categoryGroupResponseSchema,
  })
  @ApiCategoryErrors('CATEGORY_GROUP_NAME_TAKEN')
  create(
    @Body({ schema: createCategoryGroupSchema }) dto: CreateCategoryGroupDto,
  ): Promise<CategoryGroupResponse> {
    return this.categories.createGroup(dto);
  }

  @Get()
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
  @SerializeOptions({ schema: categoryGroupResponseSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'The group with its categories; isIncome is refused with a 400 (D-74)',
    standardSchema: categoryGroupResponseSchema,
  })
  @ApiCategoryErrors('CATEGORY_GROUP_NOT_FOUND', 'CATEGORY_GROUP_NAME_TAKEN')
  rename(
    @Param('id', { schema: idSchema }) id: string,
    @Body({ schema: updateCategoryGroupSchema }) dto: UpdateCategoryGroupDto,
  ): Promise<CategoryGroupResponse> {
    return this.categories.renameGroup(id, dto);
  }
}
