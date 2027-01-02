import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  SerializeOptions,
  UploadedFile,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import {
  AccountErrorCode,
  BankFileErrorCode,
  CategoryErrorCode,
  ImportErrorCode,
} from '../../common/api-error-codes.js';
import { FileUpload } from '../../common/upload/file-upload.decorator.js';
import type { UploadedFileData } from '../../common/upload/uploaded-file.js';
import { ApiImportErrors } from './api-import-errors.decorator.js';
import {
  importPreviewFormFields,
  importPreviewRequestSchema,
} from './dto/import-preview-request.dto.js';
import type { ImportPreviewRequestDto } from './dto/import-preview-request.dto.js';
import { importPreviewSchema } from './dto/import-preview-response.dto.js';
import type { ImportPreview } from './dto/import-preview-response.dto.js';
import { ImportPreviewService } from './import-preview.service.js';

/** The field of the form with the bank file. */
const FILE_FIELD = 'file';

/** The import of the files of a bank (import.md). */
@ApiTags('Imports')
@Controller('imports')
export class ImportsController {
  constructor(private readonly previews: ImportPreviewService) {}

  @Post('preview')
  @ApiOperation({ summary: 'Preview the import of a bank file' })
  @HttpCode(HttpStatus.OK)
  @FileUpload(FILE_FIELD, importPreviewFormFields)
  @SerializeOptions({ schema: importPreviewSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'Every row of the file, an xlsx or a csv, with its payee, its category and its status, each with where it comes from. Nothing is saved, the file included: to change the template, send it again (D-06)',
    standardSchema: importPreviewSchema,
  })
  @ApiImportErrors(
    AccountErrorCode.ACCOUNT_CLOSED,
    AccountErrorCode.UNKNOWN_ACCOUNT,
    ImportErrorCode.UNKNOWN_IMPORT_TEMPLATE,
    CategoryErrorCode.UNKNOWN_CATEGORY,
    BankFileErrorCode.EMPTY_FILE,
    BankFileErrorCode.NOT_XLSX_NOR_UTF8,
    BankFileErrorCode.OLD_OR_PROTECTED_EXCEL,
    BankFileErrorCode.UNREADABLE_XLSX,
    BankFileErrorCode.FILE_TOO_LARGE_INSIDE,
    BankFileErrorCode.TOO_MANY_ROWS,
    BankFileErrorCode.TOO_MANY_CELLS,
    ImportErrorCode.TOO_MUCH_TEXT,
    BankFileErrorCode.QUOTE_NOT_CLOSED,
    BankFileErrorCode.DELIMITER_MISSING,
    BankFileErrorCode.COLUMNS_NOT_FOUND,
    BankFileErrorCode.COLUMN_REPEATED,
    BankFileErrorCode.COLUMN_OUT_OF_RANGE,
    ImportErrorCode.RULES_TOO_SLOW,
  )
  preview(
    @UploadedFile() file: UploadedFileData,
    @Body({ schema: importPreviewRequestSchema }) dto: ImportPreviewRequestDto,
  ): Promise<ImportPreview> {
    return this.previews.preview(file.buffer, dto);
  }
}
