import { updateTransactionSchema } from './update-transaction.dto.js';
import { testId } from '../../../../test/support/ids.js';

describe('updateTransactionSchema', () => {
  it('parses an empty body to an empty object: no default is written (ADR-0010)', () => {
    expect(updateTransactionSchema.parse({})).toEqual({});
  });

  it('accepts null for the category, the payee and the notes', () => {
    expect(
      updateTransactionSchema.parse({
        categoryId: null,
        payeeId: null,
        notes: null,
      }),
    ).toEqual({ categoryId: null, payeeId: null, notes: null });
  });

  it('takes REGULAR as the only kind', () => {
    expect(updateTransactionSchema.parse({ kind: 'REGULAR' })).toEqual({
      kind: 'REGULAR',
    });
    for (const kind of ['STARTING_BALANCE', 'TRANSFER', 'ADJUSTMENT']) {
      expect(updateTransactionSchema.safeParse({ kind }).success).toBe(false);
    }
  });

  it('refuses the account and empty notes', () => {
    expect(
      updateTransactionSchema.safeParse({
        accountId: testId('account'),
      }).success,
    ).toBe(false);
    expect(updateTransactionSchema.safeParse({ notes: '  ' }).success).toBe(
      false,
    );
  });

  it('drops the transfer id, which no route writes', () => {
    expect(
      updateTransactionSchema.parse({
        transferId: testId('transfer'),
      }),
    ).toEqual({});
  });
});
