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
