import { Module } from '@nestjs/common';
import { PayeesController } from './payees.controller.js';
import { PayeesRepository } from './payees.repository.js';
import { PayeesService } from './payees.service.js';

/**
 * Payees (#79, rules-payees.md): controller → service → repository → the
 * scoped Prisma client, on the pattern of the domain modules (architecture §
 * Backend core modules).
 */
@Module({
  controllers: [PayeesController],
  providers: [PayeesService, PayeesRepository],
})
export class PayeesModule {}
