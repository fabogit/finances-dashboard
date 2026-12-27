import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  SerializeOptions,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import {
  CategoryErrorCode,
  ImportTemplateErrorCode,
} from '../../common/api-error-codes.js';
import { pathIdSchema } from '../../common/id.schema.js';
import { ApiImportTemplateErrors } from './api-import-template-errors.decorator.js';
import { createImportTemplateSchema } from './dto/create-import-template.dto.js';
import type { CreateImportTemplateDto } from './dto/create-import-template.dto.js';
import { importTemplateResponseSchema } from './dto/import-template-response.dto.js';
import type { ImportTemplateResponse } from './dto/import-template-response.dto.js';
import { updateImportTemplateSchema } from './dto/update-import-template.dto.js';
import type { UpdateImportTemplateDto } from './dto/update-import-template.dto.js';
import { ImportTemplatesService } from './import-templates.service.js';

/** The import templates of the user (import.md § Import templates). */
@ApiTags('Import templates')
@Controller('import-templates')
export class ImportTemplatesController {
  constructor(private readonly templates: ImportTemplatesService) {}

  @Get()
  @ApiOperation({ summary: 'List the import templates, by name' })
  @SerializeOptions({ schema: importTemplateResponseSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'Every import template of the user with its category mappings, by name ignoring case',
    standardSchema: importTemplateResponseSchema,
    isArray: true,
  })
  list(): Promise<ImportTemplateResponse[]> {
    return this.templates.list();
  }

  @Post()
  @ApiOperation({ summary: 'Create an import template' })
  @SerializeOptions({ schema: importTemplateResponseSchema })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description: 'The import template, with its category mappings',
    standardSchema: importTemplateResponseSchema,
  })
  @ApiImportTemplateErrors(
    ImportTemplateErrorCode.IMPORT_TEMPLATE_NAME_TAKEN,
    CategoryErrorCode.UNKNOWN_CATEGORY,
    ImportTemplateErrorCode.IMPORT_TEMPLATE_BUSY,
  )
  create(
    @Body({ schema: createImportTemplateSchema }) dto: CreateImportTemplateDto,
  ): Promise<ImportTemplateResponse> {
    return this.templates.create(dto);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Change an import template or its category mappings',
  })
  @SerializeOptions({ schema: importTemplateResponseSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'The import template, with the changes: columns and each list that was sent replaced whole, the rest as it was',
    standardSchema: importTemplateResponseSchema,
  })
  @ApiImportTemplateErrors(
    ImportTemplateErrorCode.IMPORT_TEMPLATE_NOT_FOUND,
    ImportTemplateErrorCode.IMPORT_TEMPLATE_NAME_TAKEN,
    ImportTemplateErrorCode.IMPORT_TEMPLATE_INCONSISTENT,
    CategoryErrorCode.UNKNOWN_CATEGORY,
    ImportTemplateErrorCode.IMPORT_TEMPLATE_BUSY,
  )
  update(
    @Param('id', { schema: pathIdSchema }) id: string,
    @Body({ schema: updateImportTemplateSchema }) dto: UpdateImportTemplateDto,
  ): Promise<ImportTemplateResponse> {
    return this.templates.update(id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete an import template' })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiResponse({
    status: HttpStatus.NO_CONTENT,
    description:
      'The import template is deleted with its category mappings; the accounts that had it as default have none (D-127)',
  })
  @ApiImportTemplateErrors(
    ImportTemplateErrorCode.IMPORT_TEMPLATE_NOT_FOUND,
    ImportTemplateErrorCode.IMPORT_TEMPLATE_BUSY,
  )
  delete(@Param('id', { schema: pathIdSchema }) id: string): Promise<void> {
    return this.templates.delete(id);
  }
}
