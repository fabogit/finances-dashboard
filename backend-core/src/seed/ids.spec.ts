import { deriveId, uuidV5 } from './ids.js';
import { testId } from '../../test/support/ids.js';

const UUID_V5 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('uuidV5', () => {
  it('matches the vector of RFC 9562 (DNS namespace, www.example.com)', () => {
    expect(
      uuidV5('6ba7b810-9dad-11d1-80b4-00c04fd430c8', 'www.example.com'),
    ).toBe('2ed6657d-e927-568b-95e1-2665a8aea6a2');
  });
});

describe('deriveId', () => {
  const user = testId('user');
  const other = testId('other user');

  it('gives a valid version 5 UUID', () => {
    expect(deriveId(user, 'Account', 'checking')).toMatch(UUID_V5);
  });

  it('is the same for the same user, table and key', () => {
    expect(deriveId(user, 'Account', 'checking')).toBe(
      deriveId(user, 'Account', 'checking'),
    );
  });

  it('changes with the user, the table and the key', () => {
    const base = deriveId(user, 'Account', 'checking');
    expect(deriveId(other, 'Account', 'checking')).not.toBe(base);
    expect(deriveId(user, 'Payee', 'checking')).not.toBe(base);
    expect(deriveId(user, 'Account', 'deposit')).not.toBe(base);
  });

  it('does not let a table and a key run into each other', () => {
    expect(deriveId(user, 'Account', 'a/b')).not.toBe(
      deriveId(user, 'Account/a', 'b'),
    );
  });
});
