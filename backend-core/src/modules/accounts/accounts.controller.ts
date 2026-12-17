import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  SerializeOptions,
} from '@nestjs/common';
import { ApiResponse, ApiTags } from '@nestjs/swagger';
import { ApiAccountErrors } from './api-account-errors.decorator.js';
import { AccountsService } from './accounts.service.js';
import { accountIdSchema } from './dto/account-fields.js';
import {
  accountResponseSchema,
  balanceResponseSchema,
} from './dto/account-response.dto.js';
import type {
  AccountResponse,
  BalanceResponse,
} from './dto/account-response.dto.js';
import { balanceQuerySchema } from './dto/balance-query.dto.js';
import type { BalanceQueryDto } from './dto/balance-query.dto.js';
import { createAccountSchema } from './dto/create-account.dto.js';
import type { CreateAccountDto } from './dto/create-account.dto.js';
import { updateAccountSchema } from './dto/update-account.dto.js';
import { updateStartingBalanceSchema } from './dto/update-starting-balance.dto.js';
import type { UpdateStartingBalanceDto } from './dto/update-starting-balance.dto.js';
import type { UpdateAccountDto } from './dto/update-account.dto.js';

/** The accounts of the user and their balances (balances.md). */
@ApiTags('Accounts')
@Controller('accounts')
export class AccountsController {
  constructor(private readonly accounts: AccountsService) {}

  @Post()
  @SerializeOptions({ schema: accountResponseSchema })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description: 'The account, opened with its starting balance',
    standardSchema: accountResponseSchema,
  })
  @ApiAccountErrors('ACCOUNT_NAME_TAKEN')
  open(
    @Body({ schema: createAccountSchema }) dto: CreateAccountDto,
  ): Promise<AccountResponse> {
    return this.accounts.open(dto);
  }

  @Get()
  @SerializeOptions({ schema: accountResponseSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'Every account of the user, closed ones included, by name ignoring case',
    standardSchema: accountResponseSchema,
    isArray: true,
  })
  list(): Promise<AccountResponse[]> {
    return this.accounts.list();
  }

  @Get(':id')
  @SerializeOptions({ schema: accountResponseSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'The account with its current balance',
    standardSchema: accountResponseSchema,
  })
  @ApiAccountErrors('ACCOUNT_NOT_FOUND')
  get(
    @Param('id', { schema: accountIdSchema }) id: string,
  ): Promise<AccountResponse> {
    return this.accounts.get(id);
  }

  @Patch(':id')
  @SerializeOptions({ schema: accountResponseSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'The account with its new name, type or institution; isOnBudget is refused (D-64)',
    standardSchema: accountResponseSchema,
  })
  @ApiAccountErrors('ACCOUNT_NOT_FOUND', 'ACCOUNT_NAME_TAKEN')
  update(
    @Param('id', { schema: accountIdSchema }) id: string,
    @Body({ schema: updateAccountSchema }) dto: UpdateAccountDto,
  ): Promise<AccountResponse> {
    return this.accounts.update(id, dto);
  }

  @Patch(':id/starting-balance')
  @SerializeOptions({ schema: accountResponseSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'The account with its new starting balance (D-65)',
    standardSchema: accountResponseSchema,
  })
  @ApiAccountErrors(
    'ACCOUNT_NOT_FOUND',
    'ACCOUNT_CLOSED',
    'STARTING_BALANCE_AFTER_TRANSACTION',
  )
  updateStartingBalance(
    @Param('id', { schema: accountIdSchema }) id: string,
    @Body({ schema: updateStartingBalanceSchema })
    dto: UpdateStartingBalanceDto,
  ): Promise<AccountResponse> {
    return this.accounts.updateStartingBalance(id, dto);
  }

  @Get(':id/balance')
  @SerializeOptions({ schema: balanceResponseSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'The balance at the date, today when none is given',
    standardSchema: balanceResponseSchema,
  })
  @ApiAccountErrors('ACCOUNT_NOT_FOUND')
  balance(
    @Param('id', { schema: accountIdSchema }) id: string,
    @Query({ schema: balanceQuerySchema }) query: BalanceQueryDto,
  ): Promise<BalanceResponse> {
    return this.accounts.balance(id, query.date);
  }
}
