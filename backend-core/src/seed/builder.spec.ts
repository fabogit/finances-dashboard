import { describe, expect, it } from 'vitest';
import { categoryLookup, UserBuilder } from './builder.js';
import { parseIsoDate, timeOfDay } from './dates.js';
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
  const checking = (b: UserBuilder) =>
    b.account({ name: 'Checking', type: 'CHECKING', isOnBudget: true });
  const coffee = (accountId: string) => ({
    accountId,
    date: parseIsoDate('2026-11-20'),
    amount: -130,
    description: 'CAFFE BANCO',
  });
  const hashes = (b: UserBuilder) =>
    b.build().transactions.map((t) => t.importHash);
  // The values come from sha256sum, on the parts of D-86 separated by a NUL.
  const FIRST =
    '03b01f724271a91414f1a85cb76c737f3fe6c288d6073dd2cd6596b6bd519cfa';
  const SECOND =
    '890e9f6d4d36c6412dcc46748cdacedb815c1f61dea801b30aaa8755e97fffe7';
  const AT_08_05_09 =
    '63a0e188db355e92c0c48f83f73a8744e287a6df1c8b2b09f6de3358263e1e83';

  it('gives identical rows the hashes of their occurrences (D-86, IMP-9)', () => {
    const b = builder();
    const account = checking(b);
    b.imported(coffee(account));
    b.imported(coffee(account));
    expect(hashes(b)).toEqual([FIRST, SECOND]);
  });

  it('has the time in the hash: two coffees at two times are not identical rows', () => {
    const b = builder();
    const account = checking(b);
    b.imported(coffee(account));
    b.imported({ ...coffee(account), time: timeOfDay(8, 5, 9) });
    expect(hashes(b)).toEqual([FIRST, AT_08_05_09]);
  });

  it('numbers the rows of each account on their own, as the files of two accounts do', () => {
    const b = builder();
    const card = b.account({
      name: 'Card',
      type: 'CREDIT_CARD',
      isOnBudget: true,
    });
    b.imported(coffee(checking(b)));
    b.imported(coffee(card));
    expect(hashes(b)).toEqual([FIRST, FIRST]);
  });

  it('has the bank id that it is given, or none', () => {
    const b = builder();
    const account = checking(b);
    b.imported(coffee(account));
    b.imported({ ...coffee(account), bankId: 'TX-1' });
    expect(b.build().transactions.map((t) => t.bankId)).toEqual([null, 'TX-1']);
  });
});
