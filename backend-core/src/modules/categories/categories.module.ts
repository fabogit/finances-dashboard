import { Module } from '@nestjs/common';
import { CategoriesController } from './categories.controller.js';
import { CategoriesRepository } from './categories.repository.js';
import { CategoriesService } from './categories.service.js';
import { CategoryGroupsController } from './category-groups.controller.js';

/**
 * Category groups and categories (#92, categories.md): controllers → service
 * → repository → the scoped Prisma client, on the pattern of the domain
 * modules (architecture § Backend core modules).
 */
@Module({
  controllers: [CategoryGroupsController, CategoriesController],
  providers: [CategoriesService, CategoriesRepository],
})
export class CategoriesModule {}
