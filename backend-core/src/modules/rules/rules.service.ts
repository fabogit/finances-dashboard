import { Injectable } from '@nestjs/common';
import { RuleActionType, RuleConditionField } from '@prisma/client';
import {
  AccountErrorCode,
  CategoryErrorCode,
  PayeeErrorCode,
  RuleErrorCode,
} from '../../common/api-error-codes.js';
import { CreateRuleDto } from './dto/create-rule.dto.js';
import { MoveRuleDto } from './dto/move-rule.dto.js';
import { RuleResponse } from './dto/rule-response.dto.js';
import { UpdateRuleDto } from './dto/update-rule.dto.js';
import type {
  ActionDefinition,
  ConditionDefinition,
} from './engine/rule-definition.js';
import { CompiledRules, compileRules } from './engine/rule-engine.js';
import { toRuleDefinition, toRuleResponse } from './rule.mapper.js';
import {
  ruleNotFound,
  RulesBusyError,
  rulesBusy,
  UnknownRuleReference,
  unknownRuleReference,
} from './rules.errors.js';
import {
  LockedRules,
  NO_REFERENCES,
  ReferenceKind,
  RuleReferences,
  RulesRepository,
} from './rules.repository.js';

/** The field of a move that names another rule, as a refusal shows it. */
const BEFORE_RULE_FIELD = 'beforeRuleId' satisfies keyof MoveRuleDto;

/**
 * The rules of the user (rules-payees.md § Rules): an ordered list, of which
 * the first that sets a field wins. Every write holds the list and checks
 * under it what the rule names. Errors leave as HTTP exceptions with a stable
 * code.
 */
@Injectable()
export class RulesService {
  constructor(private readonly rules: RulesRepository) {}

  /** Every rule, in the user's order. */
  async list(): Promise<RuleResponse[]> {
    return (await this.rules.findAll()).map(toRuleResponse);
  }

  /** Creates a rule after the last one. */
  create(dto: CreateRuleDto): Promise<RuleResponse> {
    return this.writing(referencesOf(dto), async (rules) => {
      checkReferences(dto, rules.found);
      return toRuleResponse(await rules.create(dto));
    });
  }

  /**
   * Changes a rule: a list that is sent replaces the whole list, one that is
   * left out is not touched nor checked again (D-91).
   */
  async update(id: string, dto: UpdateRuleDto): Promise<RuleResponse> {
    // An empty body changes nothing, not even updatedAt.
    if (Object.keys(dto).length === 0) {
      const rule = await this.rules.find(id);
      if (!rule) throw ruleNotFound();
      return toRuleResponse(rule);
    }
    return this.writing(referencesOf(dto), async (rules) => {
      if (!(await rules.find(id))) throw ruleNotFound();
      checkReferences(dto, rules.found);
      return toRuleResponse(await rules.update(id, dto));
    });
  }

  remove(id: string): Promise<void> {
    return this.writing(NO_REFERENCES, async (rules) => {
      if (!(await rules.find(id))) throw ruleNotFound();
      await rules.delete(id);
    });
  }

  /** Moves a rule in the order; answers the whole list, in the new order. */
  async move(
    id: string,
    { beforeRuleId }: MoveRuleDto,
  ): Promise<RuleResponse[]> {
    await this.writing(NO_REFERENCES, async (rules) => {
      const rule = await rules.find(id);
      if (!rule) throw ruleNotFound();
      if (beforeRuleId === id) return;
      const before = beforeRuleId && (await rules.find(beforeRuleId));
      if (beforeRuleId && !before) {
        throw unknownRuleReference(
          BEFORE_RULE_FIELD,
          RuleErrorCode.UNKNOWN_RULE,
        );
      }
      await rules.move(rule, before || null);
    });
    return this.list();
  }

  /**
   * The rules ready to be evaluated, in the user's order: all of them, or
   * those among `ids`, each of which must exist (422 UNKNOWN_RULE).
   */
  async compiled(ids: string[] | null): Promise<CompiledRules> {
    const rows = await this.rules.findAll(ids ?? undefined);
    if (ids) {
      const found = new Set(rows.map((row) => row.id));
      const missing = ids.findIndex((id) => !found.has(id));
      if (missing >= 0) {
        throw unknownRuleReference(
          `ruleIds.${missing}`,
          RuleErrorCode.UNKNOWN_RULE,
        );
      }
    }
    return compileRules(rows.map(toRuleDefinition));
  }

  private async writing<T>(
    named: RuleReferences,
    work: (rules: LockedRules) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.rules.withList(named, work);
    } catch (error) {
      if (error instanceof RulesBusyError) throw rulesBusy();
      throw error;
    }
  }
}

/** The code of the refusal of an id that no row of the user has, by its kind. */
const UNKNOWN_CODES = {
  [ReferenceKind.ACCOUNTS]: AccountErrorCode.UNKNOWN_ACCOUNT,
  [ReferenceKind.CATEGORIES]: CategoryErrorCode.UNKNOWN_CATEGORY,
  [ReferenceKind.PAYEES]: PayeeErrorCode.UNKNOWN_PAYEE,
} as const satisfies Record<ReferenceKind, UnknownRuleReference>;

/** An id that a rule names: its kind, and its path in the body. */
interface NamedReference {
  kind: ReferenceKind;
  id: string;
  path: string;
}

/** The ids that one condition names; `path` is that of the condition. */
function namedByCondition(
  condition: ConditionDefinition,
  path: string,
): NamedReference[] {
  switch (condition.field) {
    case RuleConditionField.PAYEE:
      return condition.payeeIds.map((id, j) => ({
        kind: ReferenceKind.PAYEES,
        id,
        path: `${path}.payeeIds.${j}`,
      }));
    case RuleConditionField.ACCOUNT:
      return condition.accountIds.map((id, j) => ({
        kind: ReferenceKind.ACCOUNTS,
        id,
        path: `${path}.accountIds.${j}`,
      }));
    case RuleConditionField.DESCRIPTION:
    case RuleConditionField.IMPORTED_PAYEE:
    case RuleConditionField.BANK_CATEGORY:
    case RuleConditionField.AMOUNT:
    case RuleConditionField.AMOUNT_IN:
    case RuleConditionField.AMOUNT_OUT:
    case RuleConditionField.DATE:
      return [];
  }
}

/** The id that one action names, if any; `path` is that of the action. */
function namedByAction(
  action: ActionDefinition,
  path: string,
): NamedReference[] {
  switch (action.type) {
    case RuleActionType.SET_PAYEE:
      return [
        {
          kind: ReferenceKind.PAYEES,
          id: action.payeeId,
          path: `${path}.payeeId`,
        },
      ];
    case RuleActionType.TRANSFER_TO:
      return [
        {
          kind: ReferenceKind.ACCOUNTS,
          id: action.accountId,
          path: `${path}.accountId`,
        },
      ];
    case RuleActionType.SET_CATEGORY:
      return [
        {
          kind: ReferenceKind.CATEGORIES,
          id: action.categoryId,
          path: `${path}.categoryId`,
        },
      ];
    case RuleActionType.SET_NOTES:
      return [];
  }
}

/** The ids that the lists of the request name, each with its path in the body. */
function namedIn({
  conditions = [],
  actions = [],
}: UpdateRuleDto): NamedReference[] {
  return [
    ...conditions.flatMap((condition, i) =>
      namedByCondition(condition, `conditions.${i}`),
    ),
    ...actions.flatMap((action, i) => namedByAction(action, `actions.${i}`)),
  ];
}

/** The ids that the request names, by kind, to lock them. */
function referencesOf(dto: UpdateRuleDto): RuleReferences {
  const named = namedIn(dto);
  const of = (kind: ReferenceKind) =>
    named.filter((ref) => ref.kind === kind).map(({ id }) => id);
  return {
    [ReferenceKind.ACCOUNTS]: of(ReferenceKind.ACCOUNTS),
    [ReferenceKind.CATEGORIES]: of(ReferenceKind.CATEGORIES),
    [ReferenceKind.PAYEES]: of(ReferenceKind.PAYEES),
  };
}

/** 422 for the first id of the request that no row of the user has (D-143). */
function checkReferences(
  dto: UpdateRuleDto,
  found: RuleReferences<ReadonlySet<string>>,
): void {
  const missing = namedIn(dto).find(({ kind, id }) => !found[kind].has(id));
  if (missing) {
    throw unknownRuleReference(missing.path, UNKNOWN_CODES[missing.kind]);
  }
}
