import { Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module.js';
import { RuleApplicationController } from './rule-application.controller.js';
import { RuleApplicationRepository } from './rule-application.repository.js';
import { RuleApplicationService } from './rule-application.service.js';
import { RulesController } from './rules.controller.js';
import { RulesRepository } from './rules.repository.js';
import { RulesService } from './rules.service.js';

/**
 * The rules (#79, rules-payees.md): controller → service → repository → the
 * scoped Prisma client, on the pattern of the domain modules (architecture §
 * Backend core modules), and the engine, pure functions in `engine/`. It
 * imports AccountsModule for the account lock (D-139).
 */
@Module({
  imports: [AccountsModule],
  controllers: [RuleApplicationController, RulesController],
  providers: [
    RulesService,
    RulesRepository,
    RuleApplicationService,
    RuleApplicationRepository,
  ],
  // The rules ready to be evaluated, for a transaction created by hand (D-94).
  exports: [RulesService],
})
export class RulesModule {}
