import { testId } from '../../../../test/support/ids.js';
import { createPayeeSchema } from './create-payee.dto.js';
import { mergeRequestSchema } from './merge-request.dto.js';
import { updatePayeeSchema } from './update-payee.dto.js';

describe('schemas of the payees module (ADR-0010)', () => {
  it('parse {} to {} in an update: no default slips into it', () => {
    expect(updatePayeeSchema.parse({})).toEqual({});
  });

  it('take null for the default category only in an update, to clear it', () => {
    expect(updatePayeeSchema.parse({ defaultCategoryId: null })).toEqual({
      defaultCategoryId: null,
    });
    expect(
      createPayeeSchema.safeParse({ name: 'Coop', defaultCategoryId: null })
        .success,
    ).toBe(false);
  });

  it('take a name of 100 characters after trimming', () => {
    const name = 'x'.repeat(100);
    expect(createPayeeSchema.parse({ name: ` ${name} ` })).toEqual({ name });
    expect(createPayeeSchema.safeParse({ name: `${name}x` }).success).toBe(
      false,
    );
  });

  it('read every id in lower case', () => {
    const id = testId('payee');
    const upper = id.toUpperCase();
    expect(mergeRequestSchema.parse({ targetPayeeId: upper })).toEqual({
      targetPayeeId: id,
    });
    expect(updatePayeeSchema.parse({ defaultCategoryId: upper })).toEqual({
      defaultCategoryId: id,
    });
  });
});
