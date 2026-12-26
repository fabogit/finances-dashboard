import {
  balanceMovedByEdit,
  isCategoryAllowed,
  isPayeeAllowed,
} from './transaction-rules.js';

describe('isCategoryAllowed (D-69, D-71, D-96)', () => {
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
      expect(isCategoryAllowed(kind, onBudget, otherOnBudget)).toBe(allowed);
    },
  );
});

describe('isPayeeAllowed (D-72)', () => {
  it.each([
    ['REGULAR', true],
    ['TRANSFER', false],
    ['ADJUSTMENT', false],
    ['STARTING_BALANCE', false],
  ] as const)('%s: %s', (kind, allowed) => {
    expect(isPayeeAllowed(kind)).toBe(allowed);
  });
});

describe('balanceMovedByEdit (D-115)', () => {
  it.each([
    [
      { isAmountChanged: true, isDateChanged: false },
      false,
      { isOwnMoved: true, isOtherMoved: false },
    ],
    [
      { isAmountChanged: false, isDateChanged: true },
      false,
      { isOwnMoved: true, isOtherMoved: false },
    ],
    [
      { isAmountChanged: false, isDateChanged: false },
      false,
      { isOwnMoved: false, isOtherMoved: false },
    ],
    [
      { isAmountChanged: true, isDateChanged: false },
      true,
      { isOwnMoved: true, isOtherMoved: true },
    ],
    [
      { isAmountChanged: false, isDateChanged: true },
      true,
      { isOwnMoved: true, isOtherMoved: false },
    ],
    [
      { isAmountChanged: true, isDateChanged: true },
      true,
      { isOwnMoved: true, isOtherMoved: true },
    ],
    [
      { isAmountChanged: false, isDateChanged: false },
      true,
      { isOwnMoved: false, isOtherMoved: false },
    ],
  ] as const)(
    'changes %o on a transfer side %s: moves %o',
    (changes, transfer, moved) => {
      expect(balanceMovedByEdit(changes, transfer)).toEqual(moved);
    },
  );
});
