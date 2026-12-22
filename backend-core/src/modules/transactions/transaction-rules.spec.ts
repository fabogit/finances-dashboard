import {
  balanceMovedByEdit,
  categoryAllowed,
  payeeAllowed,
} from './transaction-rules.js';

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

describe('balanceMovedByEdit (D-115)', () => {
  it.each([
    [{ amount: true, date: false }, false, { own: true, other: false }],
    [{ amount: false, date: true }, false, { own: true, other: false }],
    [{ amount: false, date: false }, false, { own: false, other: false }],
    [{ amount: true, date: false }, true, { own: true, other: true }],
    [{ amount: false, date: true }, true, { own: true, other: false }],
    [{ amount: true, date: true }, true, { own: true, other: true }],
    [{ amount: false, date: false }, true, { own: false, other: false }],
  ] as const)(
    'changes %o on a transfer side %s: moves %o',
    (changes, transfer, moved) => {
      expect(balanceMovedByEdit(changes, transfer)).toEqual(moved);
    },
  );
});
