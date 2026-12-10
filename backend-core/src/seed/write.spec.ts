import type { TransactionRow } from './data.js';
import { chunkRows, chunkTransactions } from './write.js';

const row = (id: string, transferId: string | null = null): TransactionRow =>
  ({
    id,
    transferId,
    kind: transferId ? 'TRANSFER' : 'REGULAR',
  }) as TransactionRow;

describe('chunkRows', () => {
  it('splits into chunks of at most the size, keeping the order', () => {
    expect(chunkRows([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunkRows([], 2)).toEqual([]);
  });
});

describe('chunkTransactions', () => {
  it('never splits the two sides of a transfer, which point to each other', () => {
    const rows = [row('a'), row('b', 'c'), row('c', 'b'), row('d')];
    // a chunk of 2 would end between b and c
    expect(chunkTransactions(rows, 2).map((c) => c.map((r) => r.id))).toEqual([
      ['a', 'b', 'c'],
      ['d'],
    ]);
  });

  it('splits at the size when no pair is open, and keeps every row', () => {
    const rows = [row('a'), row('b'), row('c'), row('d'), row('e')];
    const chunks = chunkTransactions(rows, 2);
    expect(chunks.map((c) => c.length)).toEqual([2, 2, 1]);
    expect(chunks.flat()).toEqual(rows);
  });
});
