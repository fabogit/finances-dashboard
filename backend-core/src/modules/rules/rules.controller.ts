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
  PayeeErrorCode,
  RuleErrorCode,
} from '../../common/api-error-codes.js';
import { pathIdSchema } from '../../common/id.schema.js';
import { ApiRuleErrors } from './api-rule-errors.decorator.js';
import { createRuleSchema } from './dto/create-rule.dto.js';
import type { CreateRuleDto } from './dto/create-rule.dto.js';
import { moveRuleSchema } from './dto/move-rule.dto.js';
import type { MoveRuleDto } from './dto/move-rule.dto.js';
import { ruleResponseSchema } from './dto/rule-response.dto.js';
import type { RuleResponse } from './dto/rule-response.dto.js';
import { updateRuleSchema } from './dto/update-rule.dto.js';
import type { UpdateRuleDto } from './dto/update-rule.dto.js';
import { RulesService } from './rules.service.js';

/** The rules of the user, in order (rules-payees.md § Rules). */
@ApiTags('Rules')
@Controller('rules')
export class RulesController {
  constructor(private readonly rules: RulesService) {}

  @Get()
  @ApiOperation({ summary: 'List the rules, in order' })
  @SerializeOptions({ schema: ruleResponseSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'Every rule of the user, in order: for each field the first that sets it wins (D-23)',
    standardSchema: ruleResponseSchema,
    isArray: true,
  })
  list(): Promise<RuleResponse[]> {
    return this.rules.list();
  }

  @Post()
  @ApiOperation({ summary: 'Create a rule' })
  @SerializeOptions({ schema: ruleResponseSchema })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description:
      'The rule, after the last one. It changes no existing transaction (RUL-6)',
    standardSchema: ruleResponseSchema,
  })
  @ApiRuleErrors(
    AccountErrorCode.UNKNOWN_ACCOUNT,
    CategoryErrorCode.UNKNOWN_CATEGORY,
    PayeeErrorCode.UNKNOWN_PAYEE,
    RuleErrorCode.RULES_BUSY,
  )
  create(
    @Body({ schema: createRuleSchema }) dto: CreateRuleDto,
  ): Promise<RuleResponse> {
    return this.rules.create(dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Change a rule' })
  @SerializeOptions({ schema: ruleResponseSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      'The rule, with the changes. A list that is sent replaces the whole list; one that is left out stays as it is, even with a condition on a deleted payee or with no action (D-91)',
    standardSchema: ruleResponseSchema,
  })
  @ApiRuleErrors(
    RuleErrorCode.RULE_NOT_FOUND,
    AccountErrorCode.UNKNOWN_ACCOUNT,
    CategoryErrorCode.UNKNOWN_CATEGORY,
    PayeeErrorCode.UNKNOWN_PAYEE,
    RuleErrorCode.RULES_BUSY,
  )
  update(
    @Param('id', { schema: pathIdSchema }) id: string,
    @Body({ schema: updateRuleSchema }) dto: UpdateRuleDto,
  ): Promise<RuleResponse> {
    return this.rules.update(id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a rule' })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiResponse({
    status: HttpStatus.NO_CONTENT,
    description:
      'The rule is deleted; the transactions it changed stay as they are',
  })
  @ApiRuleErrors(RuleErrorCode.RULE_NOT_FOUND, RuleErrorCode.RULES_BUSY)
  remove(@Param('id', { schema: pathIdSchema }) id: string): Promise<void> {
    return this.rules.remove(id);
  }

  @Post(':id/move')
  @ApiOperation({ summary: 'Move a rule in the order' })
  @HttpCode(HttpStatus.OK)
  @SerializeOptions({ schema: ruleResponseSchema })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Every rule of the user, in the new order',
    standardSchema: ruleResponseSchema,
    isArray: true,
  })
  @ApiRuleErrors(
    RuleErrorCode.RULE_NOT_FOUND,
    RuleErrorCode.UNKNOWN_RULE,
    RuleErrorCode.RULES_BUSY,
  )
  move(
    @Param('id', { schema: pathIdSchema }) id: string,
    @Body({ schema: moveRuleSchema }) dto: MoveRuleDto,
  ): Promise<RuleResponse[]> {
    return this.rules.move(id, dto);
  }
}
