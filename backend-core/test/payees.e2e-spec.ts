import { Logger } from '@nestjs/common';
import request from 'supertest';
import { MISSING_ID } from './support/ids.js';
import {
  createLedgerApp,
  FIXED_USER_ID,
  LedgerApp,
  resetWithFixedUser,
} from './support/ledger.js';
import { PAYEES } from './support/payees.js';
import { createCategory } from './support/transactions.js';

interface PayeeBody {
  id: string;
  name: string;
  defaultCategoryId: string | null;
  createdAt: string;
  updatedAt: string;
}

// The examples of the payees (documents/flows/rules-payees.md), on the real
// application.
describe('Payees (E2E)', () => {
  let ledger: LedgerApp;

  const post = (path: string, body: object = {}) =>
    request(ledger.server).post(`${PAYEES}${path}`).send(body);
  const patch = (id: string, body: object) =>
    request(ledger.server).patch(`${PAYEES}/${id}`).send(body);
  const list = async (): Promise<PayeeBody[]> =>
    (await request(ledger.server).get(PAYEES).expect(200)).body as PayeeBody[];

  /** Creates a payee through the API and answers it. */
  const payee = async (
    name: string,
    defaultCategoryId?: string,
  ): Promise<PayeeBody> =>
    (await post('', { name, defaultCategoryId }).expect(201)).body as PayeeBody;

  beforeAll(async () => {
    ledger = await createLedgerApp(new Date('2026-11-10T12:00:00.000Z'));
  });

  beforeEach(async () => {
    await resetWithFixedUser(ledger.db);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await ledger.app.close();
    await ledger.db.$disconnect();
  });

  describe('list, create and change', () => {
    it('creates a payee, with the name trimmed and no default category', async () => {
      const body = await payee('  Esselunga ');

      expect(body).toEqual({
        id: expect.any(String) as string,
        name: 'Esselunga',
        defaultCategoryId: null,
        createdAt: expect.any(String) as string,
        updatedAt: expect.any(String) as string,
      });
      expect(
        await ledger.db.payee.findUniqueOrThrow({ where: { id: body.id } }),
      ).toMatchObject({
        userId: FIXED_USER_ID,
        name: 'Esselunga',
        nameKey: 'esselunga',
      });
    });

    it('lists the payees by name, ignoring case', async () => {
      for (const name of ['netflix', 'Bar Centrale', 'Esselunga']) {
        await payee(name);
      }
      expect((await list()).map((p) => p.name)).toEqual([
        'Bar Centrale',
        'Esselunga',
        'netflix',
      ]);
    });

    it('takes a default category, changes it and clears it', async () => {
      const { categoryId: groceries } = await createCategory(
        ledger,
        'Food',
        'Groceries',
      );
      const { categoryId: bar } = await createCategory(ledger, 'Food', 'Bar');
      const { id } = await payee('Esselunga', groceries);
      expect((await list())[0].defaultCategoryId).toBe(groceries);

      for (const defaultCategoryId of [bar, null]) {
        const res = await patch(id, { defaultCategoryId }).expect(200);
        expect(res.body).toMatchObject({
          name: 'Esselunga',
          defaultCategoryId,
        });
      }
    });

    it('RUL-7: refuses a name that differs only by case or surrounding spaces', async () => {
      await payee('Esselunga');
      const other = await payee('Coop');

      for (const res of [
        await post('', { name: 'esselunga ' }).expect(409),
        await patch(other.id, { name: ' ESSELUNGA' }).expect(409),
      ]) {
        expect(res.body).toMatchObject({ error: 'PAYEE_NAME_TAKEN' });
      }
      expect((await list()).map((p) => p.name)).toEqual(['Coop', 'Esselunga']);
    });

    it('RUL-7: changes the case of its own name', async () => {
      const { id } = await payee('esselunga');
      const res = await patch(id, { name: 'Esselunga' }).expect(200);
      expect(res.body).toMatchObject({ id, name: 'Esselunga' });
    });

    it('changes nothing with an empty body, not even updatedAt', async () => {
      const before = await payee('Esselunga');
      const res = await patch(before.id, {}).expect(200);
      expect(res.body).toEqual(before);
    });

    it.each([
      [{}],
      [{ name: '  ' }],
      [{ name: 'x'.repeat(101) }],
      [{ name: 'a\u0000b' }],
      [{ name: null }],
      [{ name: 'Coop', defaultCategoryId: 'nope' }],
    ])('refuses %j with 400', async (body) => {
      await post('', body).expect(400);
      expect(await list()).toEqual([]);
    });

    it('answers 422 to a default category that does not exist, 404 to a payee that does not', async () => {
      const { id } = await payee('Coop');
      for (const res of [
        await post('', {
          name: 'Esselunga',
          defaultCategoryId: MISSING_ID,
        }).expect(422),
        await patch(id, { defaultCategoryId: MISSING_ID }).expect(422),
      ]) {
        expect(res.body).toMatchObject({
          error: 'UNKNOWN_DEFAULT_CATEGORY',
          message: 'defaultCategoryId: no category of the user has this id',
        });
      }
      const missing = await patch(MISSING_ID, { name: 'X' }).expect(404);
      expect(missing.body).toMatchObject({ error: 'PAYEE_NOT_FOUND' });
      expect(await list()).toHaveLength(1);
    });
  });
});
