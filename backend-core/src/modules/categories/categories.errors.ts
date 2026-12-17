import { ConflictException } from '@nestjs/common';

/**
 * Errors of the categories module. The repository throws domain errors, which
 * know nothing of HTTP; the service turns them, and its own rule violations,
 * into HTTP exceptions whose `error` is a stable code the client can test,
 * passed through by the global exception filter (D-140).
 */

/** Another group of the user has the same name key (D-79, D-110). */
export class CategoryGroupNameTakenError extends Error {
  constructor() {
    super('A category group with this name already exists');
    this.name = 'CategoryGroupNameTakenError';
  }
}

/** A group name is unique per user, ignoring case and surrounding spaces (D-79). */
export function categoryGroupNameTaken(): ConflictException {
  return new ConflictException(
    'name: a category group with this name already exists',
    'CATEGORY_GROUP_NAME_TAKEN',
  );
}
