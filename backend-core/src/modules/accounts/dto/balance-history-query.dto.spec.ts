import { balanceHistoryQuerySchema } from './balance-history-query.dto.js';

describe('balanceHistoryQuerySchema', () => {
  it('takes no bound, either bound, or both in order', () => {
    expect(balanceHistoryQuerySchema.parse({})).toEqual({});
    expect(balanceHistoryQuerySchema.parse({ from: '2026-03-01' })).toEqual({
      from: '2026-03-01',
    });
    expect(
      balanceHistoryQuerySchema.parse({ from: '2026-03-01', to: '2026-03-01' }),
    ).toEqual({ from: '2026-03-01', to: '2026-03-01' });
  });

  it('refuses a `to` before `from`, on the `to` field', () => {
    const result = balanceHistoryQuerySchema.safeParse({
      from: '2026-03-02',
      to: '2026-03-01',
    });
    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        path: ['to'],
        message: 'must not be before from',
      }),
    ]);
  });
});
