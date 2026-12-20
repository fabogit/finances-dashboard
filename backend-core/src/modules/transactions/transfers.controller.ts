import {
  Body,
  Controller,
  HttpStatus,
  Post,
  SerializeOptions,
} from '@nestjs/common';
import { ApiResponse, ApiTags } from '@nestjs/swagger';
import { ApiTransactionErrors } from './api-transaction-errors.decorator.js';
import { createTransferSchema } from './dto/create-transfer.dto.js';
import type { CreateTransferDto } from './dto/create-transfer.dto.js';
import { transferPairSchema } from './dto/transaction-response.dto.js';
import type { TransferPair } from './dto/transaction-response.dto.js';
import { TransfersService } from './transfers.service.js';

/**
 * Transfers between two of the user's accounts (transfers.md). A side is a
 * transaction: it is read, edited and deleted through /transactions/:id.
 */
@ApiTags('Transfers')
@Controller('transfers')
export class TransfersController {
  constructor(private readonly transfers: TransfersService) {}

  @Post()
  @SerializeOptions({ schema: transferPairSchema })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description:
      'The two sides, written together and linked: from has the negative amount (D-24, D-70)',
    standardSchema: transferPairSchema,
  })
  @ApiTransactionErrors(
    'UNKNOWN_ACCOUNT',
    'UNKNOWN_CATEGORY',
    'TRANSFER_SAME_ACCOUNT',
    'DATE_BEFORE_STARTING_BALANCE',
    'COUNTERPART_BEFORE_STARTING_BALANCE',
    'CATEGORY_NOT_ALLOWED',
    'ACCOUNT_BUSY',
  )
  create(
    @Body({ schema: createTransferSchema }) dto: CreateTransferDto,
  ): Promise<TransferPair> {
    return this.transfers.create(dto);
  }
}
