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
  Query,
  SerializeOptions,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { pathIdSchema } from '../../common/id.schema.js';
import { ApiAccountErrors } from './api-account-errors.decorator.js';
import { AccountsService } from './accounts.service.js';
import {
  accountClosureSchema,
  accountResponseSchema,
  balanceAdjustmentResultSchema,
  balanceHistorySchema,
  balancePreviewSchema,
  balanceResponseSchema,
  forcedDeletionSchema,
} from './dto/account-response.dto.js';
import type {
  AccountClosure,
  AccountResponse,
  BalanceAdjustmentResult,
  BalanceHistory,
  BalancePreview,
  BalanceResponse,
  ForcedDeletion,
} from './dto/account-response.dto.js';
import { balanceHistoryQuerySchema } from './dto/balance-history-query.dto.js';
import type { BalanceHistoryQueryDto } from './dto/balance-history-query.dto.js';
import { setBalanceSchema } from './dto/set-balance.dto.js';
import type { SetBalanceDto } from './dto/set-balance.dto.js';
import { balanceQuerySchema } from './dto/balance-query.dto.js';
import type { BalanceQueryDto } from './dto/balance-query.dto.js';
import { closeAccountSchema } from './dto/close-account.dto.js';
import type { CloseAccountDto } from './dto/close-account.dto.js';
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
  @ApiOperation({ summary: 'Open an account with its starting balance' })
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
  @ApiOperation({ summary: 'List the accounts, with their current balances' })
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
  @ApiOperation({ summary: 'Get an account' })
  @SerializeOptions({ schema: accountResponseSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'The account with its current balance',
    standardSchema: accountResponseSchema,
  })
  @ApiAccountErrors('ACCOUNT_NOT_FOUND')
  get(
    @Param('id', { schema: pathIdSchema }) id: string,
  ): Promise<AccountResponse> {
    return this.accounts.get(id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Edit the name, type or institution of an account' })
  @SerializeOptions({ schema: accountResponseSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'The account with its new name, type or institution; isOnBudget is refused (D-64)',
    standardSchema: accountResponseSchema,
  })
  @ApiAccountErrors('ACCOUNT_NOT_FOUND', 'ACCOUNT_NAME_TAKEN')
  update(
    @Param('id', { schema: pathIdSchema }) id: string,
    @Body({ schema: updateAccountSchema }) dto: UpdateAccountDto,
  ): Promise<AccountResponse> {
    return this.accounts.update(id, dto);
  }

  @Patch(':id/starting-balance')
  @ApiOperation({ summary: 'Change the starting balance of an account' })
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
    'ACCOUNT_BUSY',
  )
  updateStartingBalance(
    @Param('id', { schema: pathIdSchema }) id: string,
    @Body({ schema: updateStartingBalanceSchema })
    dto: UpdateStartingBalanceDto,
  ): Promise<AccountResponse> {
    return this.accounts.updateStartingBalance(id, dto);
  }

  @Post(':id/close')
  @ApiOperation({
    summary: 'Close an account, moving its balance to another when it is not 0',
  })
  @HttpCode(HttpStatus.OK)
  @SerializeOptions({ schema: accountClosureSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'The account, closed today with a balance of 0, and the transfer dated today that moved its balance, or null when it was 0 (D-63, D-115)',
    standardSchema: accountClosureSchema,
  })
  @ApiAccountErrors(
    'ACCOUNT_NOT_FOUND',
    'ACCOUNT_CLOSED',
    'ACCOUNT_HAS_FUTURE_TRANSACTIONS',
    'CLOSING_BALANCE_OUT_OF_RANGE',
    'TRANSFER_ACCOUNT_REQUIRED',
    'CATEGORY_REQUIRED',
    'TRANSFER_SAME_ACCOUNT',
    'UNKNOWN_ACCOUNT',
    'UNKNOWN_CATEGORY',
    'COUNTERPART_BEFORE_STARTING_BALANCE',
    'CATEGORY_NOT_ALLOWED',
    'DB_FOREIGN_KEY',
    'ACCOUNT_BUSY',
  )
  close(
    @Param('id', { schema: pathIdSchema }) id: string,
    @Body({ schema: closeAccountSchema }) dto: CloseAccountDto,
  ): Promise<AccountClosure> {
    return this.accounts.close(id, dto);
  }

  @Post(':id/forced-deletion/preview')
  @ApiOperation({ summary: 'Preview the forced deletion of an account' })
  @HttpCode(HttpStatus.OK)
  @SerializeOptions({ schema: forcedDeletionSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'What a forced deletion would delete and convert, for the warning shown before it; nothing is written (D-80)',
    standardSchema: forcedDeletionSchema,
  })
  @ApiAccountErrors('ACCOUNT_NOT_FOUND', 'ACCOUNT_HAS_GOAL')
  previewForcedDeletion(
    @Param('id', { schema: pathIdSchema }) id: string,
  ): Promise<ForcedDeletion> {
    return this.accounts.previewForcedDeletion(id);
  }

  @Post(':id/forced-deletion')
  @ApiOperation({ summary: 'Delete an account with all its transactions' })
  @HttpCode(HttpStatus.OK)
  @SerializeOptions({ schema: forcedDeletionSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'The account was deleted with its transactions; the other sides of its transfers are REGULAR transactions now, and no balance moved (D-80)',
    standardSchema: forcedDeletionSchema,
  })
  @ApiAccountErrors('ACCOUNT_NOT_FOUND', 'ACCOUNT_HAS_GOAL', 'ACCOUNT_BUSY')
  removeForced(
    @Param('id', { schema: pathIdSchema }) id: string,
  ): Promise<ForcedDeletion> {
    return this.accounts.removeForced(id);
  }

  @Post(':id/reopen')
  @ApiOperation({ summary: 'Reopen a closed account' })
  @HttpCode(HttpStatus.OK)
  @SerializeOptions({ schema: accountResponseSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'The account, open again with its history untouched (D-81); an open account is answered as it is',
    standardSchema: accountResponseSchema,
  })
  @ApiAccountErrors('ACCOUNT_NOT_FOUND', 'ACCOUNT_BUSY')
  reopen(
    @Param('id', { schema: pathIdSchema }) id: string,
  ): Promise<AccountResponse> {
    return this.accounts.reopen(id);
  }

  @Delete(':id')
  @ApiOperation({
    summary: 'Delete an account that has only a starting balance of 0',
  })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiResponse({
    status: HttpStatus.NO_CONTENT,
    description:
      'The account is deleted with its starting balance; it had no other transaction, and a starting balance of 0 (D-63)',
  })
  @ApiAccountErrors(
    'ACCOUNT_NOT_FOUND',
    'ACCOUNT_HAS_GOAL',
    'ACCOUNT_HAS_TRANSACTIONS',
    'ACCOUNT_BUSY',
  )
  remove(@Param('id', { schema: pathIdSchema }) id: string): Promise<void> {
    return this.accounts.remove(id);
  }

  @Get(':id/balance')
  @ApiOperation({ summary: 'Get the balance of an account at a date' })
  @SerializeOptions({ schema: balanceResponseSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'The balance at the date, today when none is given',
    standardSchema: balanceResponseSchema,
  })
  @ApiAccountErrors('ACCOUNT_NOT_FOUND')
  balance(
    @Param('id', { schema: pathIdSchema }) id: string,
    @Query({ schema: balanceQuerySchema }) query: BalanceQueryDto,
  ): Promise<BalanceResponse> {
    return this.accounts.balance(id, query.date);
  }

  @Get(':id/balance-history')
  @ApiOperation({
    summary: 'Get the balance of an account over a range of dates',
  })
  @SerializeOptions({ schema: balanceHistorySchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'The balance at `from`, then at each later date up to `to` on which the account has transactions',
    standardSchema: balanceHistorySchema,
  })
  @ApiAccountErrors('ACCOUNT_NOT_FOUND')
  history(
    @Param('id', { schema: pathIdSchema }) id: string,
    @Query({ schema: balanceHistoryQuerySchema }) query: BalanceHistoryQueryDto,
  ): Promise<BalanceHistory> {
    return this.accounts.history(id, query);
  }

  @Post(':id/balance-adjustments/preview')
  @ApiOperation({
    summary: 'Preview the adjustment that sets the balance of an account',
  })
  @HttpCode(HttpStatus.OK)
  @SerializeOptions({ schema: balancePreviewSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'The difference from the derived balance at the date; nothing is written (D-67)',
    standardSchema: balancePreviewSchema,
  })
  @ApiAccountErrors(
    'ACCOUNT_NOT_FOUND',
    'DATE_BEFORE_STARTING_BALANCE',
    'ADJUSTMENT_OUT_OF_RANGE',
  )
  previewBalance(
    @Param('id', { schema: pathIdSchema }) id: string,
    @Body({ schema: setBalanceSchema }) dto: SetBalanceDto,
  ): Promise<BalancePreview> {
    return this.accounts.previewBalance(id, dto);
  }

  @Post(':id/balance-adjustments')
  @ApiOperation({ summary: 'Set the balance of an account at a date' })
  @HttpCode(HttpStatus.OK)
  @SerializeOptions({ schema: balanceAdjustmentResultSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'The difference, computed again under the account lock, written as an ADJUSTMENT dated on the date; adjustment is null when there was none (D-67, BAL-4)',
    standardSchema: balanceAdjustmentResultSchema,
  })
  @ApiAccountErrors(
    'ACCOUNT_NOT_FOUND',
    'ACCOUNT_CLOSED',
    'DATE_BEFORE_STARTING_BALANCE',
    'ADJUSTMENT_OUT_OF_RANGE',
    'ACCOUNT_BUSY',
  )
  setBalance(
    @Param('id', { schema: pathIdSchema }) id: string,
    @Body({ schema: setBalanceSchema }) dto: SetBalanceDto,
  ): Promise<BalanceAdjustmentResult> {
    return this.accounts.setBalance(id, dto);
  }
}
