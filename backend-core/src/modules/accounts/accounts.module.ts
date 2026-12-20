import { Module } from '@nestjs/common';
import { AccountLock } from './account-lock.js';
import { AccountsController } from './accounts.controller.js';
import { AccountsRepository } from './accounts.repository.js';
import { AccountsService } from './accounts.service.js';

/**
 * Accounts with derived balances (#91, balances.md): controller → service →
 * repository → the scoped Prisma client. The pattern the domain modules
 * follow (architecture § Backend core modules). It exports AccountLock, the
 * one way into the account lock for the modules that write transactions.
 */
@Module({
  controllers: [AccountsController],
  providers: [AccountsService, AccountsRepository, AccountLock],
  // The account lock, for the modules that write transactions (D-139).
  exports: [AccountLock],
})
export class AccountsModule {}
