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
  AccountErrorCode,
  CategoryErrorCode,
  FilterErrorCode,
  PayeeErrorCode,
  TransactionErrorCode,
} from '../../common/api-error-codes.js';
import { pathIdSchema } from '../../common/id.schema.js';
import { ApiTransactionErrors } from './api-transaction-errors.decorator.js';
import { createTransactionSchema } from './dto/create-transaction.dto.js';
import type { CreateTransactionDto } from './dto/create-transaction.dto.js';
import { updateTransactionSchema } from './dto/update-transaction.dto.js';
import type { UpdateTransactionDto } from './dto/update-transaction.dto.js';
import {
  searchPageSchema,
  transactionResponseSchema,
} from './dto/transaction-response.dto.js';
import type {
  SearchPage,
  TransactionResponse,
} from './dto/transaction-response.dto.js';
import { searchTransactionsSchema } from './dto/search-transactions.dto.js';
import type { SearchTransactionsDto } from './dto/search-transactions.dto.js';
import { TransactionsService } from './transactions.service.js';

/** The transactions of the user (balances.md, transfers.md). */
@ApiTags('Transactions')
@Controller('transactions')
export class TransactionsController {
  constructor(private readonly transactions: TransactionsService) {}

  @Post()
  @ApiOperation({ summary: 'Create a transaction' })
  @SerializeOptions({ schema: transactionResponseSchema })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description:
      'The transaction, created REGULAR (D-25). The rules of the user fill the fields left out, and no other (D-94)',
    standardSchema: transactionResponseSchema,
  })
  @ApiTransactionErrors(
    AccountErrorCode.UNKNOWN_ACCOUNT,
    CategoryErrorCode.UNKNOWN_CATEGORY,
    PayeeErrorCode.UNKNOWN_PAYEE,
    AccountErrorCode.DATE_BEFORE_STARTING_BALANCE,
    TransactionErrorCode.CATEGORY_NOT_ALLOWED,
    AccountErrorCode.ACCOUNT_CLOSED,
    FilterErrorCode.DB_FOREIGN_KEY,
    AccountErrorCode.ACCOUNT_BUSY,
  )
  create(
    @Body({ schema: createTransactionSchema }) dto: CreateTransactionDto,
  ): Promise<TransactionResponse> {
    return this.transactions.create(dto);
  }

  @Post('search')
  @ApiOperation({ summary: 'Search the transactions' })
  @HttpCode(HttpStatus.OK)
  @SerializeOptions({ schema: searchPageSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'The transactions that match the filters, newest first, a page at a time (D-40); categoryIds [null] is the uncategorised view (CAT-3)',
    standardSchema: searchPageSchema,
  })
  @ApiTransactionErrors()
  search(
    @Body({ schema: searchTransactionsSchema }) dto: SearchTransactionsDto,
  ): Promise<SearchPage> {
    return this.transactions.search(dto);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a transaction' })
  @SerializeOptions({ schema: transactionResponseSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'The transaction',
    standardSchema: transactionResponseSchema,
  })
  @ApiTransactionErrors(TransactionErrorCode.TRANSACTION_NOT_FOUND)
  get(
    @Param('id', { schema: pathIdSchema }) id: string,
  ): Promise<TransactionResponse> {
    return this.transactions.get(id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Edit a transaction' })
  @SerializeOptions({ schema: transactionResponseSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'The transaction as edited. On a side of a transfer the amount and the notes change on both sides, the date and the category on this one (D-73); kind REGULAR converts an ADJUSTMENT (D-69)',
    standardSchema: transactionResponseSchema,
  })
  @ApiTransactionErrors(
    TransactionErrorCode.TRANSACTION_NOT_FOUND,
    TransactionErrorCode.STARTING_BALANCE_READ_ONLY,
    TransactionErrorCode.KIND_NOT_CONVERTIBLE,
    CategoryErrorCode.UNKNOWN_CATEGORY,
    PayeeErrorCode.UNKNOWN_PAYEE,
    AccountErrorCode.DATE_BEFORE_STARTING_BALANCE,
    TransactionErrorCode.CATEGORY_NOT_ALLOWED,
    TransactionErrorCode.PAYEE_NOT_ALLOWED,
    TransactionErrorCode.TRANSFER_AMOUNT_ZERO,
    TransactionErrorCode.TRANSFER_AMOUNT_OUT_OF_RANGE,
    AccountErrorCode.ACCOUNT_CLOSED,
    FilterErrorCode.DB_FOREIGN_KEY,
    AccountErrorCode.ACCOUNT_BUSY,
  )
  update(
    @Param('id', { schema: pathIdSchema }) id: string,
    @Body({ schema: updateTransactionSchema }) dto: UpdateTransactionDto,
  ): Promise<TransactionResponse> {
    return this.transactions.update(id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a transaction' })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiResponse({
    status: HttpStatus.NO_CONTENT,
    description:
      'The transaction is deleted; a side of a transfer with the other side (D-24)',
  })
  @ApiTransactionErrors(
    TransactionErrorCode.TRANSACTION_NOT_FOUND,
    TransactionErrorCode.STARTING_BALANCE_READ_ONLY,
    AccountErrorCode.ACCOUNT_CLOSED,
    AccountErrorCode.ACCOUNT_BUSY,
  )
  remove(@Param('id', { schema: pathIdSchema }) id: string): Promise<void> {
    return this.transactions.remove(id);
  }
}
