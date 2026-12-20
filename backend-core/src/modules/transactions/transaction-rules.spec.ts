import { categoryAllowed, payeeAllowed } from './transaction-rules.js';

describe('categoryAllowed (D-69, D-71, D-96)', () => {
  it.each([
    ['REGULAR', true, null, true],
    ['REGULAR', false, null, false],
    ['ADJUSTMENT', true, null, false],
    ['ADJUSTMENT', false, null, false],
    ['STARTING_BALANCE', true, null, false],
    ['STARTING_BALANCE', false, null, false],
    ['TRANSFER', true, false, true],
    ['TRANSFER', false, true, false],
    ['TRANSFER', true, true, false],
    ['TRANSFER', false, false, false],
  ] as const)(
    '%s on an account on-budget %s, the other on-budget %s: %s',
    (kind, onBudget, otherOnBudget, allowed) => {
      expect(categoryAllowed(kind, onBudget, otherOnBudget)).toBe(allowed);
    },
  );
});

describe('payeeAllowed (D-72)', () => {
  it.each([
    ['REGULAR', true],
    ['TRANSFER', false],
    ['ADJUSTMENT', false],
    ['STARTING_BALANCE', false],
  ] as const)('%s: %s', (kind, allowed) => {
    expect(payeeAllowed(kind)).toBe(allowed);
  });
});
