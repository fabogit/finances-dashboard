import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Param,
  Patch,
  Post,
  SerializeOptions,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { pathIdSchema } from '../../common/id.schema.js';
import { ApiPayeeErrors } from './api-payee-errors.decorator.js';
import { createPayeeSchema } from './dto/create-payee.dto.js';
import type { CreatePayeeDto } from './dto/create-payee.dto.js';
import { payeeResponseSchema } from './dto/payee-response.dto.js';
import type { PayeeResponse } from './dto/payee-response.dto.js';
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
    'PAYEE_NAME_TAKEN',
    'DB_FOREIGN_KEY',
    'UNKNOWN_DEFAULT_CATEGORY',
    'PAYEE_BUSY',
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
    'PAYEE_NOT_FOUND',
    'PAYEE_NAME_TAKEN',
    'DB_FOREIGN_KEY',
    'UNKNOWN_DEFAULT_CATEGORY',
    'PAYEE_BUSY',
  )
  update(
    @Param('id', { schema: pathIdSchema }) id: string,
    @Body({ schema: updatePayeeSchema }) dto: UpdatePayeeDto,
  ): Promise<PayeeResponse> {
    return this.payees.update(id, dto);
  }
}
