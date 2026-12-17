import { updateStartingBalanceSchema } from './update-starting-balance.dto.js';

describe('updateStartingBalanceSchema (ADR-0010)', () => {
  it('parses {} to {}: no default slips into an update', () => {
    expect(updateStartingBalanceSchema.parse({})).toEqual({});
  });

  it('takes the amount and the date on their own', () => {
    expect(updateStartingBalanceSchema.parse({ amount: -500 })).toEqual({
      amount: -500,
    });
    expect(updateStartingBalanceSchema.parse({ date: '2026-02-01' })).toEqual({
      date: '2026-02-01',
    });
  });

  it('refuses null, since a starting balance always has both', () => {
    expect(
      updateStartingBalanceSchema.safeParse({ amount: null }).success,
    ).toBe(false);
    expect(updateStartingBalanceSchema.safeParse({ date: null }).success).toBe(
      false,
    );
  });
});
