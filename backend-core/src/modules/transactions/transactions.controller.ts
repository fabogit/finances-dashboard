import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Param,
  Post,
  SerializeOptions,
} from '@nestjs/common';
import { ApiResponse, ApiTags } from '@nestjs/swagger';
import { ApiTransactionErrors } from './api-transaction-errors.decorator.js';
import { createTransactionSchema } from './dto/create-transaction.dto.js';
import type { CreateTransactionDto } from './dto/create-transaction.dto.js';
import { transactionIdSchema } from './dto/transaction-fields.js';
import { transactionResponseSchema } from './dto/transaction-response.dto.js';
import type { TransactionResponse } from './dto/transaction-response.dto.js';
import { TransactionsService } from './transactions.service.js';

/** The transactions of the user (balances.md, transfers.md). */
@ApiTags('Transactions')
@Controller('transactions')
export class TransactionsController {
  constructor(private readonly transactions: TransactionsService) {}

  @Post()
  @SerializeOptions({ schema: transactionResponseSchema })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description: 'The transaction, created REGULAR (D-25)',
    standardSchema: transactionResponseSchema,
  })
  @ApiTransactionErrors(
    'UNKNOWN_ACCOUNT',
    'UNKNOWN_CATEGORY',
    'UNKNOWN_PAYEE',
    'DATE_BEFORE_STARTING_BALANCE',
    'CATEGORY_NOT_ALLOWED',
    'ACCOUNT_BUSY',
  )
  create(
    @Body({ schema: createTransactionSchema }) dto: CreateTransactionDto,
  ): Promise<TransactionResponse> {
    return this.transactions.create(dto);
  }

  @Get(':id')
  @SerializeOptions({ schema: transactionResponseSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'The transaction',
    standardSchema: transactionResponseSchema,
  })
  @ApiTransactionErrors('TRANSACTION_NOT_FOUND')
  get(
    @Param('id', { schema: transactionIdSchema }) id: string,
  ): Promise<TransactionResponse> {
    return this.transactions.get(id);
  }
}
