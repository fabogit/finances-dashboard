import { TransactionKind } from '@prisma/client';
import { AccountErrorCode } from '../../common/api-error-codes.js';
import {
  notTransferable,
  transferSameAccount,
  unknownReference,
} from './transactions.errors.js';

describe('the field that an error of a transaction names (D-140)', () => {
  it('a field that no body has does not compile', () => {
    // Never called: tsc reads it, and fails on a marked line that compiles.
    const refused = () => {
      // @ts-expect-error a field of no body
      unknownReference('toAcountId', AccountErrorCode.UNKNOWN_ACCOUNT);
      // @ts-expect-error a field of no body, of one item of a list
      notTransferable('transactionIdz.0', TransactionKind.TRANSFER);
      // @ts-expect-error a field of no body
      transferSameAccount('acountId');
    };

    expect(refused).toBeInstanceOf(Function);
  });
});
