import { describe, expect, it } from 'vitest';
import { categoryLookup, UserBuilder } from './builder.js';
import { parseIsoDate } from './dates.js';
import { testId } from '../../test/support/ids.js';

const USER = testId('user');

function builder(): UserBuilder {
  const b = new UserBuilder({
    userId: USER,
    timeZone: 'Europe/Rome',
    stamp: parseIsoDate('2026-12-03'),
  });
  b.user();
  return b;
}

describe('categoryLookup', () => {
  it('returns the id of a category the bootstrap created', () => {
    const { categories } = builder().bootstrapCategories();
    expect(categoryLookup(categories)('GROCERIES')).toBe(
      categories.get('GROCERIES'),
    );
  });

  it('throws for a key the bootstrap did not create, instead of giving undefined', () => {
    const { categories } = builder().bootstrapCategories({
      omit: ['ELECTRONICS'],
    });
    expect(() => categoryLookup(categories)('ELECTRONICS')).toThrow(
      /ELECTRONICS/,
    );
    expect(() => categoryLookup(categories)('GROCRIES')).toThrow(/GROCRIES/);
  });
});

describe('UserBuilder.imported', () => {
  const row = (b: UserBuilder, accountId: string, description: string) =>
    b.imported({
      accountId,
      date: parseIsoDate('2026-11-20'),
      amount: -130,
      description,
    });

  it('gives identical rows different hashes and different rows different ones (IMP-9)', () => {
    const b = builder();
    const account = b.account({
      name: 'Checking',
      type: 'CHECKING',
      isOnBudget: true,
    });
    row(b, account, 'CAFFE BANCO');
    row(b, account, 'CAFFE BANCO');
    row(b, account, 'OTHER');
    const hashes = b.build().transactions.map((t) => t.importHash);
    expect(hashes.every((h) => h !== null)).toBe(true);
    expect(new Set(hashes).size).toBe(3);
  });

  it('leaves the bank id empty', () => {
    const b = builder();
    const account = b.account({
      name: 'Checking',
      type: 'CHECKING',
      isOnBudget: true,
    });
    row(b, account, 'CAFFE BANCO');
    expect(b.build().transactions[0].bankId).toBeNull();
  });
});
