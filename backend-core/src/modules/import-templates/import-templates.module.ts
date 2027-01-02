import { Module } from '@nestjs/common';
import { ImportTemplatesController } from './import-templates.controller.js';
import { ImportTemplatesRepository } from './import-templates.repository.js';
import { ImportTemplatesService } from './import-templates.service.js';

/**
 * Import templates (#189, import.md § Import templates): controller → service
 * → repository → the scoped Prisma client, on the pattern of the domain
 * modules (architecture § Backend core modules).
 */
@Module({
  controllers: [ImportTemplatesController],
  providers: [ImportTemplatesService, ImportTemplatesRepository],
  // The templates of the user, for the preview of an import (#191).
  exports: [ImportTemplatesService],
})
export class ImportTemplatesModule {}
