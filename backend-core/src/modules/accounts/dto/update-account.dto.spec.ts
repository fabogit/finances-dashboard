import { updateAccountSchema } from './update-account.dto.js';

describe('updateAccountSchema (ADR-0010)', () => {
  it('parses {} to {}: no default slips into an update', () => {
    expect(updateAccountSchema.parse({})).toEqual({});
  });

  it('BAL-13: refuses isOnBudget, whatever its value', () => {
    for (const isOnBudget of [true, false, null, 'no']) {
      const result = updateAccountSchema.safeParse({ isOnBudget });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]).toMatchObject({
        path: ['isOnBudget'],
        message: 'cannot be changed after the account is created (D-64)',
      });
    }
  });

  it('takes null for the institution, to clear it', () => {
    expect(updateAccountSchema.parse({ institution: null })).toEqual({
      institution: null,
    });
  });

  it('refuses a null name or type, which cannot be cleared', () => {
    expect(updateAccountSchema.safeParse({ name: null }).success).toBe(false);
    expect(updateAccountSchema.safeParse({ type: null }).success).toBe(false);
  });

  it('drops the fields it does not know, such as the currency', () => {
    expect(updateAccountSchema.parse({ currency: 'USD', name: ' A ' })).toEqual(
      { name: 'A' },
    );
  });
});
