import { Module } from '@nestjs/common';
import { ImportTemplatesModule } from '../import-templates/import-templates.module.js';
import { RulesModule } from '../rules/rules.module.js';
import { ImportPreviewRepository } from './import-preview.repository.js';
import { ImportPreviewService } from './import-preview.service.js';
import { ImportsController } from './imports.controller.js';

/**
 * The import of a bank file (#191, import.md): controller → service →
 * repository, with the reader of the files in `file/` and the preview of their
 * rows in `preview/`, pure functions. The templates and the rules come from
 * their modules.
 */
@Module({
  imports: [ImportTemplatesModule, RulesModule],
  controllers: [ImportsController],
  providers: [ImportPreviewService, ImportPreviewRepository],
})
export class ImportsModule {}
