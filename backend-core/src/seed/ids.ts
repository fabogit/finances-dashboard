import { createHash } from 'node:crypto';

/**
 * A UUID version 5 (RFC 9562 § 5.5): the first 16 bytes of the SHA-1 of the
 * namespace and the name, with the version and variant bits set. The same
 * namespace and name always give the same UUID.
 */
export function uuidV5(namespace: string, name: string): string {
  const hash = createHash('sha1')
    .update(Buffer.from(namespace.replace(/-/g, ''), 'hex'))
    .update(name)
    .digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}

/**
 * The id of a seeded row: a UUID version 5 in the namespace of its user, named
 * after the table and the natural key of the row (the `nameKey` of a named
 * row, the account and the position of a transaction, …). Two users never
 * share an id, and the same row of the same user has the same id in every run
 * (D-132). A NUL separates the table from the key, so that no table and key
 * run into another pair.
 */
export function deriveId(userId: string, table: string, key: string): string {
  return uuidV5(userId, `${table}\u0000${key}`);
}
