import { Module } from '@nestjs/common';
import { AccountsController } from './accounts.controller.js';
import { AccountsRepository } from './accounts.repository.js';
import { AccountsService } from './accounts.service.js';

/**
 * Accounts with derived balances (#91, balances.md): controller → service →
 * repository → the scoped Prisma client. The pattern the domain modules
 * follow (architecture § Backend core modules).
 */
@Module({
  controllers: [AccountsController],
  providers: [AccountsService, AccountsRepository],
})
export class AccountsModule {}
