import { Transaction } from '@prisma/client';
import { AccountState } from '../accounts/account-lock.js';
import type { ScopedTransaction } from '../accounts/account-lock.js';
import {
  PairWriter,
  pairWriterOn,
  writeTransferPair,
} from './transfer-pair.js';
import type {
  NewTransaction,
  TransactionChange,
} from './transactions.repository.js';

const account = (id: string, isOnBudget: boolean): AccountState => ({
  id,
  isOnBudget,
  closedAt: null,
  startingBalance: { id: `${id}-start`, amount: 0, date: '2026-01-01' },
});

/** A writer that keeps the rows in memory and knows the categories given. */
function memoryWriter(categories: string[] = []) {
  const rows = new Map<string, Transaction>();
  let next = 0;
  const writer: PairWriter = {
    create: (row: NewTransaction) => {
      const id = `t${++next}`;
      const created = {
        id,
        accountId: row.accountId,
        kind: row.kind,
        amount: row.amount,
        date: new Date(`${row.date}T00:00:00.000Z`),
        categoryId: row.categoryId ?? null,
        payeeId: row.payeeId ?? null,
        notes: row.notes ?? null,
        transferId: row.transferId ?? null,
      } as Transaction;
      rows.set(id, created);
      return Promise.resolve(created);
    },
    update: (id: string, change: TransactionChange) => {
      const row = { ...rows.get(id)! };
      if (change.transferId !== undefined) row.transferId = change.transferId;
      rows.set(id, row);
      return Promise.resolve(row);
    },
    isKnownCategory: (id) => Promise.resolve(categories.includes(id)),
    accountName: (id) => Promise.resolve(`Account ${id}`),
  };
  return { writer, rows };
}

describe('writeTransferPair (D-70, D-71, D-72)', () => {
  it('writes two TRANSFER sides with opposite amounts, the date and the notes, each pointing to the other', async () => {
    const { writer, rows } = memoryWriter();
    const [from, to] = await writeTransferPair(
      writer,
      account('a', true),
      account('b', true),
      { amount: 30000, date: '2026-11-01', notes: 'Closing account' },
    );
    expect(from).toMatchObject({
      accountId: 'a',
      kind: 'TRANSFER',
      amount: -30000,
      notes: 'Closing account',
      categoryId: null,
      payeeId: null,
      transferId: to.id,
    });
    expect(to).toMatchObject({
      accountId: 'b',
      kind: 'TRANSFER',
      amount: 30000,
      notes: 'Closing account',
      categoryId: null,
      payeeId: null,
      transferId: from.id,
    });
    expect(rows.get(from.id)?.transferId).toBe(to.id);
    expect(rows.get(to.id)?.transferId).toBe(from.id);
  });

  it.each([
    ['on-budget to off-budget', true, false, 'from'],
    ['off-budget to on-budget', false, true, 'to'],
  ] as const)(
    'puts the category on the on-budget side, %s',
    async (_case, fromOnBudget, toOnBudget, side) => {
      const { writer } = memoryWriter(['cat']);
      const [from, to] = await writeTransferPair(
        writer,
        account('a', fromOnBudget),
        account('b', toOnBudget),
        { amount: 100, date: '2026-11-01', categoryId: 'cat' },
      );
      expect(from.categoryId).toBe(side === 'from' ? 'cat' : null);
      expect(to.categoryId).toBe(side === 'to' ? 'cat' : null);
    },
  );

  it('refuses a category on a transfer that does not cross the boundary, writing nothing', async () => {
    const { writer, rows } = memoryWriter(['cat']);
    await expect(
      writeTransferPair(writer, account('a', true), account('b', true), {
        amount: 100,
        date: '2026-11-01',
        categoryId: 'cat',
      }),
    ).rejects.toMatchObject({
      response: { error: 'CATEGORY_NOT_ALLOWED' },
    });
    expect(rows.size).toBe(0);
  });

  it('refuses a category the user does not have, writing nothing', async () => {
    const { writer, rows } = memoryWriter();
    await expect(
      writeTransferPair(writer, account('a', true), account('b', false), {
        amount: 100,
        date: '2026-11-01',
        categoryId: 'missing',
      }),
    ).rejects.toMatchObject({ response: { error: 'UNKNOWN_CATEGORY' } });
    expect(rows.size).toBe(0);
  });
});

describe('pairWriterOn', () => {
  /** A transaction of the scoped client that records what it is asked. */
  const fakeTx = () => {
    const create = vi.fn((args: unknown) => Promise.resolve(args));
    const update = vi.fn((args: unknown) => Promise.resolve(args));
    const tx = { transaction: { create, update } };
    return { tx: tx as unknown as ScopedTransaction, create, update };
  };

  it('writes every field of a new row, the absent references as null, the date as a DATE', async () => {
    const { tx, create } = fakeTx();

    await pairWriterOn(tx, 'user-1').create({
      accountId: 'a1',
      kind: 'TRANSFER',
      date: '2026-11-01',
      amount: -100,
    });

    expect(create).toHaveBeenCalledWith({
      data: {
        userId: 'user-1',
        accountId: 'a1',
        kind: 'TRANSFER',
        date: new Date('2026-11-01T00:00:00.000Z'),
        amount: -100,
        categoryId: null,
        payeeId: null,
        notes: null,
        transferId: null,
      },
    });
  });

  it('changes only the fields given, and clears the ones given as null', async () => {
    const { tx, update } = fakeTx();

    await pairWriterOn(tx, 'user-1').update('t1', {
      transferId: 't2',
      categoryId: null,
    });

    expect(update).toHaveBeenCalledWith({
      where: { id: 't1' },
      data: {
        kind: undefined,
        date: undefined,
        amount: undefined,
        categoryId: null,
        payeeId: undefined,
        notes: undefined,
        transferId: 't2',
      },
    });
  });
});
