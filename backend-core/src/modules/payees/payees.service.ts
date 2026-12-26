import { Injectable } from '@nestjs/common';
import { WarningCode } from '../../common/warning-codes.js';
import { toNameKey } from '../../common/name-key.js';
import { CreatePayeeDto } from './dto/create-payee.dto.js';
import { MergeRequestDto } from './dto/merge-request.dto.js';
import {
  PayeeDeletionPreview,
  PayeeDeletionResult,
  PayeeDeletionWarning,
  PayeeMergePreview,
  PayeeMergeResult,
  PayeeResponse,
} from './dto/payee-response.dto.js';
import { UpdatePayeeDto } from './dto/update-payee.dto.js';
import { toPayeeResponse } from './payee.mapper.js';
import {
  mergeTargetIsSelf,
  payeeBusy,
  PayeeBusyError,
  PayeeMissingError,
  payeeNameTaken,
  PayeeNameTakenError,
  payeeNotFound,
  unknownDefaultCategory,
  unknownMergeTarget,
} from './payees.errors.js';
import {
  PayeeLeftovers,
  PayeeReferences,
  PayeesRepository,
} from './payees.repository.js';

/**
 * The rules of the payees (rules-payees.md § Payees): names unique per user,
 * a default category of the user, and a merge or a deletion that previews its
 * counts and changes nothing before the confirmation. Errors leave as HTTP
 * exceptions with a stable code.
 */
@Injectable()
export class PayeesService {
  constructor(private readonly payees: PayeesRepository) {}

  /** Every payee of the user, by name ignoring case. */
  async list(): Promise<PayeeResponse[]> {
    return (await this.payees.findAll()).map(toPayeeResponse);
  }

  async create(dto: CreatePayeeDto): Promise<PayeeResponse> {
    await this.checkCategory(dto.defaultCategoryId);
    try {
      return toPayeeResponse(
        await this.payees.create({
          name: dto.name,
          nameKey: toNameKey(dto.name),
          defaultCategoryId: dto.defaultCategoryId ?? null,
        }),
      );
    } catch (error) {
      throw translate(error);
    }
  }

  /** Renames a payee, or sets or clears its default category. */
  async update(id: string, dto: UpdatePayeeDto): Promise<PayeeResponse> {
    const payee = await this.payees.find(id);
    if (!payee) throw payeeNotFound();
    // An empty body changes nothing, not even updatedAt.
    if (Object.keys(dto).length === 0) return toPayeeResponse(payee);
    await this.checkCategory(dto.defaultCategoryId);
    try {
      return toPayeeResponse(
        await this.payees.update(id, {
          name: dto.name,
          nameKey: dto.name === undefined ? undefined : toNameKey(dto.name),
          defaultCategoryId: dto.defaultCategoryId,
        }),
      );
    } catch (error) {
      throw translate(error);
    }
  }

  /** What a merge would move (RUL-11). Writes nothing. */
  async previewMerge(
    id: string,
    { targetPayeeId }: MergeRequestDto,
  ): Promise<PayeeMergePreview> {
    const payee = await this.payees.find(id);
    if (!payee) throw payeeNotFound();
    const target = checkedTarget(
      id,
      targetPayeeId,
      await this.payees.find(targetPayeeId),
    );
    return mergeOf(payee, target, await this.payees.countReferences(id));
  }

  /**
   * Merges a payee into another, in one database transaction: checks the
   * target again and answers what it moved, not what the preview counted.
   */
  async confirmMerge(
    id: string,
    { targetPayeeId }: MergeRequestDto,
  ): Promise<PayeeMergeResult> {
    try {
      return await this.payees.withRemoval(
        id,
        targetPayeeId,
        async (removal) => {
          const target = checkedTarget(id, targetPayeeId, removal.target);
          const counts = await removal.countReferences();
          await removal.mergeInto(target);
          return mergeOf(removal.payee, target, counts);
        },
      );
    } catch (error) {
      throw translate(error);
    }
  }

  /** What a deletion would change (RUL-12). Writes nothing. */
  async previewDeletion(id: string): Promise<PayeeDeletionPreview> {
    const payee = await this.payees.find(id);
    if (!payee) throw payeeNotFound();
    const counts = await this.payees.countReferences(id);
    const warnings = warningsOf(counts, await this.payees.countLeftovers(id));
    if (counts.transactions + counts.rules > 0) {
      warnings.push(WarningCode.MERGE_SUGGESTED);
    }
    return { payeeId: id, counts, warnings };
  }

  /** Deletes a payee, in one database transaction; answers what it changed. */
  async confirmDeletion(id: string): Promise<PayeeDeletionResult> {
    try {
      return await this.payees.withRemoval(id, null, async (removal) => {
        const counts = await removal.countReferences();
        const warnings = warningsOf(counts, await removal.countLeftovers());
        await removal.delete();
        return { payeeId: id, counts, warnings };
      });
    } catch (error) {
      throw translate(error);
    }
  }

  /** 422 for a default category the user does not have (D-143). */
  private async checkCategory(id: string | null | undefined): Promise<void> {
    if (id && !(await this.payees.hasCategory(id))) {
      throw unknownDefaultCategory();
    }
  }
}

/** The target of a merge: another payee of the user (D-91), or a 422. */
function checkedTarget<T>(id: string, targetId: string, target: T | null): T {
  if (targetId === id) throw mergeTargetIsSelf();
  if (!target) throw unknownMergeTarget();
  return target;
}

/** A merge: the target keeps its default category, or takes the payee's. */
function mergeOf(
  payee: { id: string; defaultCategoryId: string | null },
  target: { id: string; defaultCategoryId: string | null },
  counts: PayeeReferences,
): PayeeMergePreview {
  return {
    payeeId: payee.id,
    targetPayeeId: target.id,
    counts,
    defaultCategoryId: target.defaultCategoryId ?? payee.defaultCategoryId,
  };
}

function warningsOf(
  counts: PayeeReferences,
  leftovers: PayeeLeftovers,
): PayeeDeletionWarning[] {
  const warnings: PayeeDeletionWarning[] = [];
  if (counts.ruleActions > 0) warnings.push(WarningCode.RULE_ACTIONS_REMOVED);
  if (leftovers.rulesWithoutActions > 0) {
    warnings.push(WarningCode.RULES_LEFT_WITHOUT_ACTIONS);
  }
  if (leftovers.conditionsWithoutPayee > 0) {
    warnings.push(WarningCode.CONDITIONS_ON_DELETED_PAYEE);
  }
  return warnings;
}

/** The HTTP answer to a domain error of the repository; anything else as it is. */
function translate(error: unknown): unknown {
  if (error instanceof PayeeNameTakenError) return payeeNameTaken();
  if (error instanceof PayeeMissingError) return payeeNotFound();
  if (error instanceof PayeeBusyError) return payeeBusy();
  return error;
}
