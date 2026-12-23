import { idSchema } from '../../../common/id.schema.js';
import { createCategorySchema } from './create-category.dto.js';
import { deletionRequestSchema } from './deletion-request.dto.js';
import { updateCategoryGroupSchema } from './update-category-group.dto.js';
import { updateCategorySchema } from './update-category.dto.js';
import { testId } from '../../../../test/support/ids.js';

describe('update schemas of the categories module (ADR-0010)', () => {
  it('parse {} to {}: no default slips into an update', () => {
    expect(updateCategoryGroupSchema.parse({})).toEqual({});
    expect(updateCategorySchema.parse({})).toEqual({});
  });

  it('refuse isIncome on a group, whatever its value (D-142)', () => {
    for (const isIncome of [true, false, null, 'yes']) {
      const result = updateCategoryGroupSchema.safeParse({ isIncome });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]).toMatchObject({
        path: ['isIncome'],
        message: 'cannot be changed after the group is created (D-142)',
      });
    }
  });

  it('trim the name and refuse an empty one, or one past 100 characters', () => {
    expect(updateCategorySchema.parse({ name: ' Rent ' })).toEqual({
      name: 'Rent',
    });
    expect(updateCategorySchema.safeParse({ name: '   ' }).success).toBe(false);
    expect(
      updateCategoryGroupSchema.safeParse({ name: 'x'.repeat(101) }).success,
    ).toBe(false);
    expect(
      updateCategoryGroupSchema.safeParse({ name: 'x'.repeat(100) }).success,
    ).toBe(true);
  });

  it('refuse a null name, which cannot be cleared', () => {
    expect(updateCategorySchema.safeParse({ name: null }).success).toBe(false);
    expect(updateCategoryGroupSchema.safeParse({ name: null }).success).toBe(
      false,
    );
  });

  it('drop the fields they do not know, such as the systemKey', () => {
    expect(updateCategorySchema.parse({ systemKey: 'X', name: 'A' })).toEqual({
      name: 'A',
    });
  });

  it('take null for the classification, to clear it (D-62)', () => {
    expect(updateCategorySchema.parse({ expenseType: null })).toEqual({
      expenseType: null,
    });
    expect(updateCategorySchema.parse({ expenseType: 'WANTS' })).toEqual({
      expenseType: 'WANTS',
    });
  });

  it('read every id in lower case, in a path or in a body', () => {
    const lower = testId('category');
    const upper = lower.toUpperCase();
    expect(upper).not.toBe(lower);
    expect(idSchema.parse(upper)).toBe(lower);
    expect(deletionRequestSchema.parse({ targetCategoryId: upper })).toEqual({
      targetCategoryId: lower,
    });
    expect(updateCategorySchema.parse({ groupId: upper })).toEqual({
      groupId: lower,
    });
    expect(
      createCategorySchema.parse({ groupId: upper, name: 'Rent' }),
    ).toMatchObject({ groupId: lower });
  });
});
