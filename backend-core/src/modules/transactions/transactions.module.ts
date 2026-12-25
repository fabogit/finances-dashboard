import { Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module.js';
import { RulesModule } from '../rules/rules.module.js';
import { TransactionsController } from './transactions.controller.js';
import { TransactionsRepository } from './transactions.repository.js';
import { TransactionsService } from './transactions.service.js';
import { TransfersController } from './transfers.controller.js';
import { TransfersService } from './transfers.service.js';

/**
 * Transactions with their kind, and transfers (#74; balances.md,
 * transfers.md): controllers → services → repository → the scoped Prisma
 * client, on the pattern of the domain modules (architecture § Backend core
 * modules). It imports AccountsModule for the account lock (D-139), and
 * RulesModule for the rules on a transaction created by hand (D-94).
 */
@Module({
  imports: [AccountsModule, RulesModule],
  controllers: [TransactionsController, TransfersController],
  providers: [TransactionsService, TransfersService, TransactionsRepository],
})
export class TransactionsModule {}
