import { z } from 'zod';

/**
 * The id of a row in a request, in the path or in the body, in lower case: a
 * UUID is the same in either case, and the database answers it in lower case.
 * Normalised here, once, so that services and repositories compare and order
 * ids as strings (the two accounts of a transfer, the keys of the counts, the
 * order of the locks). Every id a request takes goes through it; the ids of a
 * response come from the database.
 */
export const idSchema = z.uuid().toLowerCase();

/**
 * `idSchema` for the `id` of a path, with the description Swagger shows on
 * the parameter. A schema of its own: a description on `idSchema` would also
 * reach every body field built from it that has none.
 */
export const pathIdSchema = idSchema.meta({
  description: 'The id of the resource, a UUID in upper or lower case',
});
