import { importHashOf } from './import-hash.js';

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
