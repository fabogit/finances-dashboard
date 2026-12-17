import {
  Body,
  Controller,
  HttpStatus,
  Param,
  Patch,
  Post,
  SerializeOptions,
} from '@nestjs/common';
import { ApiResponse, ApiTags } from '@nestjs/swagger';
import { ApiCategoryErrors } from './api-category-errors.decorator.js';
import { CategoriesService } from './categories.service.js';
import { createCategorySchema } from './dto/create-category.dto.js';
import type { CreateCategoryDto } from './dto/create-category.dto.js';
import { idSchema } from './dto/category-fields.js';
import { categoryResponseSchema } from './dto/category-response.dto.js';
import { updateCategorySchema } from './dto/update-category.dto.js';
import type { UpdateCategoryDto } from './dto/update-category.dto.js';
import type { CategoryResponse } from './dto/category-response.dto.js';

/** The categories of the user, inside their groups (categories.md). */
@ApiTags('Categories')
@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Post()
  @SerializeOptions({ schema: categoryResponseSchema })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description: 'The category, in its group',
    standardSchema: categoryResponseSchema,
  })
  @ApiCategoryErrors(
    'CATEGORY_NAME_TAKEN',
    'GROUP_NOT_FOUND',
    'EXPENSE_TYPE_ON_INCOME',
  )
  create(
    @Body({ schema: createCategorySchema }) dto: CreateCategoryDto,
  ): Promise<CategoryResponse> {
    return this.categories.createCategory(dto);
  }

  @Patch(':id')
  @SerializeOptions({ schema: categoryResponseSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'The category, renamed, moved or classified',
    standardSchema: categoryResponseSchema,
  })
  @ApiCategoryErrors(
    'CATEGORY_NOT_FOUND',
    'CATEGORY_NAME_TAKEN',
    'GROUP_NOT_FOUND',
    'INCOME_SPENDING_MISMATCH',
    'EXPENSE_TYPE_ON_INCOME',
  )
  update(
    @Param('id', { schema: idSchema }) id: string,
    @Body({ schema: updateCategorySchema }) dto: UpdateCategoryDto,
  ): Promise<CategoryResponse> {
    return this.categories.updateCategory(id, dto);
  }
}
