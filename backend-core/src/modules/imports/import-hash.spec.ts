import { importHasher, importHashOf } from './import-hash.js';

const ROW = {
  date: '2026-12-01',
  time: '10:30:00',
  amount: -120,
  description: 'BAR CENTRALE',
};

describe('the exact hash of a row (D-86)', () => {
  it('is a SHA-256 of the date, the time, the cents, the description and the occurrence', () => {
    // The values come from sha256sum, on the parts separated by a NUL.
    expect(importHashOf(ROW, 1)).toBe(
      'd0e2a91f815226f8d5bb2c32f739db6d89ebb69bda95662f654d1d812bd84608',
    );
    expect(importHashOf({ ...ROW, time: null }, 1)).toBe(
      'd7e2c24c0c100530385f8fdbc7cfb3744a757ff60d23d23e05459aa2c8b4d8ff',
    );
  });

  it('changes with each of its parts', () => {
    const hashes = [
      importHashOf(ROW, 1),
      importHashOf(ROW, 2),
      importHashOf({ ...ROW, date: '2026-12-02' }, 1),
      importHashOf({ ...ROW, time: null }, 1),
      importHashOf({ ...ROW, time: '10:30:01' }, 1),
      importHashOf({ ...ROW, amount: 120 }, 1),
      importHashOf({ ...ROW, description: 'Bar Centrale' }, 1),
    ];
    expect(new Set(hashes).size).toBe(hashes.length);
  });
});

describe('the hashes of the rows of one file (IMP-9)', () => {
  const FIRST =
    'd0e2a91f815226f8d5bb2c32f739db6d89ebb69bda95662f654d1d812bd84608';

  it('numbers the identical rows from 1, in the order of the file', () => {
    // The values come from sha256sum, as above, with 1 and 2 as the last part.
    const hashOf = importHasher();
    expect([hashOf(ROW), hashOf({ ...ROW })]).toEqual([
      FIRST,
      '3be7d3e299237af36dd43caa99906174163e13b6ce5bbca340ae29558f8ea142',
    ]);
  });

  it('starts again from 1 for a row that differs in the time only', () => {
    const hashOf = importHasher();
    hashOf(ROW);
    expect(hashOf({ ...ROW, time: '10:31:00' })).toBe(
      'e42928b0a34a8f3d84bdf07cd3152cf167e2cd1a01fef766cc785c0063ed0c38',
    );
    expect(hashOf({ ...ROW, time: null })).toBe(
      'd7e2c24c0c100530385f8fdbc7cfb3744a757ff60d23d23e05459aa2c8b4d8ff',
    );
  });

  it('starts again from 1 for another file, which repeats the rows of the first (IMP-8)', () => {
    importHasher()(ROW);
    expect(importHasher()(ROW)).toBe(FIRST);
  });
});
