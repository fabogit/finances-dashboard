import { decodeCursor, encodeCursor } from './search-cursor.js';

describe('the search cursor', () => {
  const position = {
    date: '2026-10-05',
    createdAt: new Date('2026-11-09T12:34:56.789Z'),
    id: '3f2b8c1a-6d4e-4b7a-9c05-1e8f7a2d5b90',
  };

  it('gives back the position it was made from', () => {
    expect(decodeCursor(encodeCursor(position))).toEqual(position);
  });

  it('refuses what it did not write', () => {
    const json = (value: unknown) =>
      Buffer.from(JSON.stringify(value)).toString('base64url');
    for (const cursor of [
      'nonsense',
      json({ d: 1 }),
      json({ d: '2026-10-05', c: 'yesterday', i: position.id }),
      json({ d: '2026-02-30', c: '2026-11-09T12:34:56.789Z', i: position.id }),
      json({ d: '2026-10-05', c: '2026-11-09T12:34:56.789Z', i: 'x' }),
      // PostgreSQL has no year 0: the search would answer 500.
      json({ d: '2026-10-05', c: '0000-12-31T23:59:59.999Z', i: position.id }),
    ]) {
      expect(decodeCursor(cursor)).toBeNull();
    }
  });
});
