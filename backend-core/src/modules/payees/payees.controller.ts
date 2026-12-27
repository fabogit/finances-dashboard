import {
  Body,
  Controller,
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
  FilterErrorCode,
  PayeeErrorCode,
} from '../../common/api-error-codes.js';
import { pathIdSchema } from '../../common/id.schema.js';
import { ApiPayeeErrors } from './api-payee-errors.decorator.js';
import { createPayeeSchema } from './dto/create-payee.dto.js';
import type { CreatePayeeDto } from './dto/create-payee.dto.js';
import { mergeRequestSchema } from './dto/merge-request.dto.js';
import type { MergeRequestDto } from './dto/merge-request.dto.js';
import {
  payeeDeletionPreviewSchema,
  payeeDeletionResultSchema,
  payeeMergePreviewSchema,
  payeeMergeResultSchema,
  payeeResponseSchema,
} from './dto/payee-response.dto.js';
import type {
  PayeeDeletionPreview,
  PayeeDeletionResult,
  PayeeMergePreview,
  PayeeMergeResult,
  PayeeResponse,
} from './dto/payee-response.dto.js';
import { updatePayeeSchema } from './dto/update-payee.dto.js';
import type { UpdatePayeeDto } from './dto/update-payee.dto.js';
import { PayeesService } from './payees.service.js';

/** The payees of the user (rules-payees.md § Payees). */
@ApiTags('Payees')
@Controller('payees')
export class PayeesController {
  constructor(private readonly payees: PayeesService) {}

  @Get()
  @ApiOperation({ summary: 'List the payees, by name' })
  @SerializeOptions({ schema: payeeResponseSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Every payee of the user, by name ignoring case',
    standardSchema: payeeResponseSchema,
    isArray: true,
  })
  list(): Promise<PayeeResponse[]> {
    return this.payees.list();
  }

  @Post()
  @ApiOperation({ summary: 'Create a payee' })
  @SerializeOptions({ schema: payeeResponseSchema })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description: 'The payee',
    standardSchema: payeeResponseSchema,
  })
  @ApiPayeeErrors(
    PayeeErrorCode.PAYEE_NAME_TAKEN,
    FilterErrorCode.DB_FOREIGN_KEY,
    PayeeErrorCode.UNKNOWN_DEFAULT_CATEGORY,
    PayeeErrorCode.PAYEE_BUSY,
  )
  create(
    @Body({ schema: createPayeeSchema }) dto: CreatePayeeDto,
  ): Promise<PayeeResponse> {
    return this.payees.create(dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Rename a payee or change its default category' })
  @SerializeOptions({ schema: payeeResponseSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'The payee, with the changes',
    standardSchema: payeeResponseSchema,
  })
  @ApiPayeeErrors(
    PayeeErrorCode.PAYEE_NOT_FOUND,
    PayeeErrorCode.PAYEE_NAME_TAKEN,
    FilterErrorCode.DB_FOREIGN_KEY,
    PayeeErrorCode.UNKNOWN_DEFAULT_CATEGORY,
    PayeeErrorCode.PAYEE_BUSY,
  )
  update(
    @Param('id', { schema: pathIdSchema }) id: string,
    @Body({ schema: updatePayeeSchema }) dto: UpdatePayeeDto,
  ): Promise<PayeeResponse> {
    return this.payees.update(id, dto);
  }

  @Post(':id/merge/preview')
  @ApiOperation({ summary: 'Preview the merge of a payee into another' })
  @HttpCode(HttpStatus.OK)
  @SerializeOptions({ schema: payeeMergePreviewSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'What would move to the target, and the default category it would have; nothing is written (D-91)',
    standardSchema: payeeMergePreviewSchema,
  })
  @ApiPayeeErrors(
    PayeeErrorCode.PAYEE_NOT_FOUND,
    PayeeErrorCode.UNKNOWN_MERGE_TARGET,
    PayeeErrorCode.MERGE_TARGET_IS_SELF,
  )
  previewMerge(
    @Param('id', { schema: pathIdSchema }) id: string,
    @Body({ schema: mergeRequestSchema }) dto: MergeRequestDto,
  ): Promise<PayeeMergePreview> {
    return this.payees.previewMerge(id, dto);
  }

  @Post(':id/merge')
  @ApiOperation({ summary: 'Merge a payee into another' })
  @HttpCode(HttpStatus.OK)
  @SerializeOptions({ schema: payeeMergeResultSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'The transactions, the rule conditions and the rule actions moved to the target, which takes the default category only when it has none; the merged payee is deleted. All in one database transaction; the counts are what the merge did (D-91)',
    standardSchema: payeeMergeResultSchema,
  })
  @ApiPayeeErrors(
    PayeeErrorCode.PAYEE_NOT_FOUND,
    PayeeErrorCode.UNKNOWN_MERGE_TARGET,
    PayeeErrorCode.MERGE_TARGET_IS_SELF,
    PayeeErrorCode.PAYEE_BUSY,
  )
  confirmMerge(
    @Param('id', { schema: pathIdSchema }) id: string,
    @Body({ schema: mergeRequestSchema }) dto: MergeRequestDto,
  ): Promise<PayeeMergeResult> {
    return this.payees.confirmMerge(id, dto);
  }

  @Post(':id/deletion/preview')
  @ApiOperation({ summary: 'Preview the deletion of a payee' })
  @HttpCode(HttpStatus.OK)
  @SerializeOptions({ schema: payeeDeletionPreviewSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'What points to the payee, and what the deletion would leave in the rules; nothing is written (D-91)',
    standardSchema: payeeDeletionPreviewSchema,
  })
  @ApiPayeeErrors(PayeeErrorCode.PAYEE_NOT_FOUND)
  previewDeletion(
    @Param('id', { schema: pathIdSchema }) id: string,
  ): Promise<PayeeDeletionPreview> {
    return this.payees.previewDeletion(id);
  }

  @Post(':id/deletion')
  @ApiOperation({ summary: 'Delete a payee' })
  @HttpCode(HttpStatus.OK)
  @SerializeOptions({ schema: payeeDeletionResultSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'Its transactions have no payee and keep the imported one; the rule actions that set it are removed, and the conditions lose it. All in one database transaction; the counts are what the deletion did (D-91)',
    standardSchema: payeeDeletionResultSchema,
  })
  @ApiPayeeErrors(PayeeErrorCode.PAYEE_NOT_FOUND, PayeeErrorCode.PAYEE_BUSY)
  confirmDeletion(
    @Param('id', { schema: pathIdSchema }) id: string,
  ): Promise<PayeeDeletionResult> {
    return this.payees.confirmDeletion(id);
  }
}
