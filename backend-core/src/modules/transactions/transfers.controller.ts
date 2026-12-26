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
  CategoryErrorCode,
  FilterErrorCode,
  TransactionErrorCode,
} from '../../common/api-error-codes.js';
import { ApiTransactionErrors } from './api-transaction-errors.decorator.js';
import { createTransferSchema } from './dto/create-transfer.dto.js';
import { linkTransferSchema } from './dto/link-transfer.dto.js';
import type { LinkTransferDto } from './dto/link-transfer.dto.js';
import type { CreateTransferDto } from './dto/create-transfer.dto.js';
import { transferPairSchema } from './dto/transaction-response.dto.js';
import type { TransferPair } from './dto/transaction-response.dto.js';
import { transferFromTransactionSchema } from './dto/transfer-from-transaction.dto.js';
import type { TransferFromTransactionDto } from './dto/transfer-from-transaction.dto.js';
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
  @ApiOperation({ summary: 'Create a transfer between two accounts' })
  @SerializeOptions({ schema: transferPairSchema })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description:
      'The two sides, written together and linked: from has the negative amount (D-24, D-70)',
    standardSchema: transferPairSchema,
  })
  @ApiTransactionErrors(
    AccountErrorCode.UNKNOWN_ACCOUNT,
    CategoryErrorCode.UNKNOWN_CATEGORY,
    TransactionErrorCode.TRANSFER_SAME_ACCOUNT,
    AccountErrorCode.DATE_BEFORE_STARTING_BALANCE,
    TransactionErrorCode.COUNTERPART_BEFORE_STARTING_BALANCE,
    TransactionErrorCode.CATEGORY_NOT_ALLOWED,
    AccountErrorCode.ACCOUNT_CLOSED,
    FilterErrorCode.DB_FOREIGN_KEY,
    AccountErrorCode.ACCOUNT_BUSY,
  )
  create(
    @Body({ schema: createTransferSchema }) dto: CreateTransferDto,
  ): Promise<TransferPair> {
    return this.transfers.create(dto);
  }

  @Post('from-transaction')
  @ApiOperation({ summary: 'Turn a transaction into a transfer' })
  @SerializeOptions({ schema: transferPairSchema })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description:
      'The transaction, now a side of the transfer, and the counterpart generated on accountId: from has the negative amount',
    standardSchema: transferPairSchema,
  })
  @ApiTransactionErrors(
    TransactionErrorCode.UNKNOWN_TRANSACTION,
    AccountErrorCode.UNKNOWN_ACCOUNT,
    CategoryErrorCode.UNKNOWN_CATEGORY,
    TransactionErrorCode.NOT_TRANSFERABLE,
    TransactionErrorCode.TRANSFER_SAME_ACCOUNT,
    TransactionErrorCode.TRANSFER_AMOUNT_ZERO,
    TransactionErrorCode.TRANSFER_AMOUNT_OUT_OF_RANGE,
    TransactionErrorCode.COUNTERPART_BEFORE_STARTING_BALANCE,
    TransactionErrorCode.CATEGORY_NOT_ALLOWED,
    AccountErrorCode.ACCOUNT_CLOSED,
    FilterErrorCode.DB_FOREIGN_KEY,
    AccountErrorCode.ACCOUNT_BUSY,
  )
  fromTransaction(
    @Body({ schema: transferFromTransactionSchema })
    dto: TransferFromTransactionDto,
  ): Promise<TransferPair> {
    return this.transfers.fromTransaction(dto);
  }

  @Post('links')
  @ApiOperation({ summary: 'Link two transactions as a transfer' })
  @HttpCode(HttpStatus.OK)
  @SerializeOptions({ schema: transferPairSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'The two transactions, now the sides of one transfer, with their dates and amounts: from has the negative amount (TRF-10)',
    standardSchema: transferPairSchema,
  })
  @ApiTransactionErrors(
    TransactionErrorCode.UNKNOWN_TRANSACTION,
    TransactionErrorCode.NOT_TRANSFERABLE,
    TransactionErrorCode.TRANSFER_SAME_ACCOUNT,
    TransactionErrorCode.AMOUNTS_NOT_OPPOSITE,
    TransactionErrorCode.NOTES_DIFFER,
    AccountErrorCode.ACCOUNT_CLOSED,
    AccountErrorCode.ACCOUNT_BUSY,
  )
  link(
    @Body({ schema: linkTransferSchema }) dto: LinkTransferDto,
  ): Promise<TransferPair> {
    return this.transfers.link(dto);
  }
}
