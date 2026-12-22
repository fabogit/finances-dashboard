import { z } from 'zod';

/**
 * The message of a text field that holds a NUL character; the exception
 * filter prefixes it with the path of the field (`name: must not …`).
 */
export const NUL_CHARACTER_ERROR = 'must not contain a NUL character';

/**
 * Refuses a NUL character (`\u0000`), which PostgreSQL `text` cannot hold:
 * as a `400` on the field (D-140), not as the `500 DB_P2039` the write would
 * end in. Every text field of a request body ends with it, after its `trim`,
 * `min` and `max`: `z.string().trim().min(1).max(100).check(noNulCharacter)`.
 * `trim` does not remove a NUL, so the check sees it wherever it is. It adds
 * nothing to the JSON Schema, so Swagger shows the field as before.
 */
export const noNulCharacter = z.refine<string>(
  (value: string) => !value.includes('\u0000'),
  { error: NUL_CHARACTER_ERROR },
);
