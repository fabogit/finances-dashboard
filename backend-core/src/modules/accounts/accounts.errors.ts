import { NotFoundException } from '@nestjs/common';

/**
 * Errors of the accounts module. The repository throws domain errors, which
 * know nothing of HTTP; the service turns them, and its own rule violations,
 * into HTTP exceptions whose `error` is a stable code the client can test
 * (`ACCOUNT_NOT_FOUND`), passed through by the global exception filter.
 */

/** Another account of the user has the same name key (D-79, D-110). */
export class AccountNameTakenError extends Error {
  constructor() {
    super('An account with this name already exists');
    this.name = 'AccountNameTakenError';
  }
}

/**
 * The account does not exist, or belongs to another user: the same answer
 * for both, so it tells nothing about other users' rows (D-48, D-130).
 */
export function accountNotFound(): NotFoundException {
  return new NotFoundException('Account not found', 'ACCOUNT_NOT_FOUND');
}
