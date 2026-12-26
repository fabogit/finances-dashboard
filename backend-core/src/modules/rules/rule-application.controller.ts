import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  SerializeOptions,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import {
  AccountErrorCode,
  RuleErrorCode,
  TransactionErrorCode,
} from '../../common/api-error-codes.js';
import { ApiRuleErrors } from './api-rule-errors.decorator.js';
import {
  applicationPreviewRequestSchema,
  applicationPreviewSchema,
  applicationRequestSchema,
  applicationResultSchema,
} from './dto/rule-application.dto.js';
import type {
  ApplicationPreview,
  ApplicationPreviewRequestDto,
  ApplicationRequestDto,
  ApplicationResult,
} from './dto/rule-application.dto.js';
import { RuleApplicationService } from './rule-application.service.js';

/** The rules on existing transactions, on request (rules-payees.md § Where rules run). */
@ApiTags('Rules')
@Controller('rules/application')
export class RuleApplicationController {
  constructor(private readonly application: RuleApplicationService) {}

  @Post('preview')
  @ApiOperation({ summary: 'Preview the rules on existing transactions' })
  @HttpCode(HttpStatus.OK)
  @SerializeOptions({ schema: applicationPreviewSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'The REGULAR transactions among those that match the filters that the rules would change, a page at a time; nothing is written (RUL-6). A rule replaces a value already set; a transfer action does nothing here',
    standardSchema: applicationPreviewSchema,
  })
  @ApiRuleErrors(RuleErrorCode.UNKNOWN_RULE)
  preview(
    @Body({ schema: applicationPreviewRequestSchema })
    dto: ApplicationPreviewRequestDto,
  ): Promise<ApplicationPreview> {
    return this.application.preview(dto);
  }

  @Post()
  @ApiOperation({ summary: 'Apply the rules to existing transactions' })
  @HttpCode(HttpStatus.OK)
  @SerializeOptions({ schema: applicationResultSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'The transactions named are changed as the preview showed, in one database transaction, on closed accounts too (D-115)',
    standardSchema: applicationResultSchema,
  })
  @ApiRuleErrors(
    RuleErrorCode.PREVIEW_OUTDATED,
    RuleErrorCode.UNKNOWN_RULE,
    TransactionErrorCode.UNKNOWN_TRANSACTION,
    AccountErrorCode.ACCOUNT_BUSY,
  )
  apply(
    @Body({ schema: applicationRequestSchema }) dto: ApplicationRequestDto,
  ): Promise<ApplicationResult> {
    return this.application.apply(dto);
  }
}
