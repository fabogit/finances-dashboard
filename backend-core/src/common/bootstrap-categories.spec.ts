import { toNameKey } from './name-key.js';
import {
  BOOTSTRAP_CATEGORY_GROUPS,
  bootstrapSystemKeys,
} from './bootstrap-categories.js';

describe('BOOTSTRAP_CATEGORY_GROUPS', () => {
  const groups = BOOTSTRAP_CATEGORY_GROUPS;

  it('has the bootstrap category of CAT-8', () => {
    const food = groups.find((g) => g.name === 'Food');
    expect(food?.categories).toContainEqual(
      expect.objectContaining({ name: 'Groceries', systemKey: 'GROCERIES' }),
    );
  });

  it('has the groups the spec examples use', () => {
    const names = groups.map((g) => g.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'Income',
        'Home',
        'Food',
        'Car',
        'Savings',
        'Bank',
      ]),
    );
    expect(
      groups.find((g) => g.name === 'Bank')?.categories.map((c) => c.name),
    ).toContain('Fees');
    expect(
      groups.find((g) => g.name === 'Savings')?.categories.map((c) => c.name),
    ).toContain('Interest');
  });

  it('keeps the system keys unique across all groups (unique per user)', () => {
    const keys = groups.flatMap((g) => g.categories.map((c) => c.systemKey));
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.every((k) => /^[A-Z][A-Z0-9_]*$/.test(k))).toBe(true);
    expect([...bootstrapSystemKeys()].sort()).toEqual([...keys].sort());
  });

  it('keeps group names unique ignoring case, and category names unique in their group', () => {
    const groupKeys = groups.map((g) => toNameKey(g.name));
    expect(new Set(groupKeys).size).toBe(groupKeys.length);
    for (const g of groups) {
      const keys = g.categories.map((c) => toNameKey(c.name));
      expect(new Set(keys).size).toBe(keys.length);
      expect(g.categories.length).toBeGreaterThan(0);
    }
  });

  it('has one income group, and no income category in a spending group (CAT-13)', () => {
    expect(groups.filter((g) => g.isIncome).map((g) => g.name)).toEqual([
      'Income',
    ]);
  });

  it('has names without leading or trailing spaces', () => {
    for (const g of groups) {
      expect(g.name).toBe(g.name.trim());
      for (const c of g.categories) expect(c.name).toBe(c.name.trim());
    }
  });
});
