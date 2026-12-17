import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Post,
  SerializeOptions,
} from '@nestjs/common';
import { ApiResponse, ApiTags } from '@nestjs/swagger';
import { ApiCategoryErrors } from './api-category-errors.decorator.js';
import { CategoriesService } from './categories.service.js';
import { createCategoryGroupSchema } from './dto/create-category-group.dto.js';
import type { CreateCategoryGroupDto } from './dto/create-category-group.dto.js';
import { categoryGroupResponseSchema } from './dto/category-response.dto.js';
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
}
