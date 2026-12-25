import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ResourceBusyException } from '../../common/resource-busy.js';

/*
 * Errors of the rules module. The repositories throw domain errors, which know
 * nothing of HTTP; the services turn them, and their own violations, into HTTP
 * exceptions whose `error` is a stable code (D-140). The global filter logs
 * the message of a 4xx, so no message holds a text of a rule, a text of the
 * bank or the name of a payee.
 */

/**
 * A write gave up and wrote nothing: another write held a row it needed past
 * ROW_LOCK_TIMEOUT_MS, its transaction could not start or finish in time, or
 * the database aborted it to break a deadlock (src/common/row-lock.ts).
 */
export class RulesBusyError extends Error {
  constructor() {
    super('The rules are busy with another write');
    this.name = 'RulesBusyError';
  }
}

/** Something a confirmation read before its locks is no longer the same under them. */
export class PreviewOutdatedError extends Error {
  constructor(readonly changed: number) {
    super('The transactions, or what the rules give them, changed');
    this.name = 'PreviewOutdatedError';
  }
}

/** 503 with `Retry-After`: the same request can be sent again (D-140). */
export function rulesBusy(): ResourceBusyException {
  return new ResourceBusyException(
    'The rules are busy with another write: retry',
    'RULES_BUSY',
  );
}

/**
 * The rule of the path does not exist, or belongs to another user: the same
 * answer for both (D-48, D-130).
 */
export function ruleNotFound(): NotFoundException {
  return new NotFoundException('Rule not found', 'RULE_NOT_FOUND');
}

/** What a request about rules can name, by the code of the refusal (D-143). */
const REFERENCE_NAMES = {
  UNKNOWN_RULE: 'rule',
  UNKNOWN_PAYEE: 'payee',
  UNKNOWN_CATEGORY: 'category',
  UNKNOWN_ACCOUNT: 'account',
  UNKNOWN_TRANSACTION: 'transaction',
} as const;

/** The code of a reference in the body that no row of the user has. */
export type UnknownRuleReference = keyof typeof REFERENCE_NAMES;

/**
 * An id of the body is of no row of the user: it does not exist, or belongs
 * to another user, with the same answer (D-143). `field` is its path.
 */
export function unknownRuleReference(
  field: string,
  code: UnknownRuleReference,
): UnprocessableEntityException {
  return new UnprocessableEntityException(
    `${field}: no ${REFERENCE_NAMES[code]} of the user has this id`,
    code,
  );
}

/**
 * Some of the transactions to change, or what the rules give them, are not
 * those of the preview: nothing is written, and the user looks at a new one.
 * The message counts them and holds none of their values.
 */
export function previewOutdated(changed: number): ConflictException {
  return new ConflictException(
    `items: ${changed} of the transactions, or what the rules give them, changed since the preview; ask for it again`,
    'PREVIEW_OUTDATED',
  );
}
