import {
  balanceSchema,
  centsSchema,
  isValidCents,
  MAX_CENTS,
  MIN_CENTS,
  sumToCents,
} from './money.schema.js';

describe('centsSchema (D-59, ADR-0010)', () => {
  it('accepts an integer within the bounds of a 32-bit Int', () => {
    expect(centsSchema.parse(MAX_CENTS)).toBe(2_147_483_647);
    expect(centsSchema.parse(MIN_CENTS)).toBe(-2_147_483_648);
    expect(centsSchema.parse(0)).toBe(0);
  });

  it('refuses one cent past either bound', () => {
    expect(centsSchema.safeParse(MAX_CENTS + 1).success).toBe(false);
    expect(centsSchema.safeParse(MIN_CENTS - 1).success).toBe(false);
  });

  it('refuses euros written as a decimal, and amounts as strings', () => {
    expect(centsSchema.safeParse(12.5).success).toBe(false);
    expect(centsSchema.safeParse('1250').success).toBe(false);
  });
});

describe('balanceSchema', () => {
  it('accepts a sum past the bounds of Int, which a balance can be', () => {
    expect(balanceSchema.parse(3_000_000_000)).toBe(3_000_000_000);
  });

  it('refuses a value that is not a safe integer', () => {
    expect(balanceSchema.safeParse(Number.MAX_SAFE_INTEGER + 2).success).toBe(
      false,
    );
    expect(balanceSchema.safeParse(0.5).success).toBe(false);
  });
});

describe('isValidCents', () => {
  it('tells whether a computed amount can be stored in a money column', () => {
    expect(isValidCents(MAX_CENTS)).toBe(true);
    expect(isValidCents(MAX_CENTS + 1)).toBe(false);
    expect(isValidCents(MIN_CENTS - 1)).toBe(false);
  });
});

describe('sumToCents', () => {
  it('reads the bigint of a SUM as a number', () => {
    expect(sumToCents(3_000_000_000n)).toBe(3_000_000_000);
    expect(sumToCents(-450n)).toBe(-450);
  });

  it('reads a number as it is, and the null of a SUM over no rows as 0', () => {
    expect(sumToCents(220000)).toBe(220000);
    expect(sumToCents(null)).toBe(0);
  });

  it('throws on a sum past the safe integers instead of losing cents', () => {
    expect(() => sumToCents(BigInt(Number.MAX_SAFE_INTEGER) + 1n)).toThrow();
  });
});
