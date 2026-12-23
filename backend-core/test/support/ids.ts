import { uuidV5 } from '../../src/seed/ids.js';

/** The nil UUID (RFC 9562 § 5.9), the namespace of the ids below. */
const NAMESPACE = '00000000-0000-0000-0000-000000000000';

/**
 * The id a test gives to what it names, `testId('checking')`. The same name
 * always gives the same id, so a test that fails, fails again, and what it
 * prints does not change from one run to the next.
 */
export const testId = (name: string): string => uuidV5(NAMESPACE, name);

/** An id no row has. */
export const MISSING_ID = testId('missing');
