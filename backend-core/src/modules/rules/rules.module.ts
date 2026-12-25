import { Module } from '@nestjs/common';
import { RulesController } from './rules.controller.js';
import { RulesRepository } from './rules.repository.js';
import { RulesService } from './rules.service.js';

/**
 * The rules (#79, rules-payees.md): controller → service → repository → the
 * scoped Prisma client, on the pattern of the domain modules (architecture §
 * Backend core modules), and the engine, pure functions in `engine/`.
 */
@Module({
  controllers: [RulesController],
  providers: [RulesService, RulesRepository],
})
export class RulesModule {}
