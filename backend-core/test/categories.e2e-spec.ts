import { Logger } from '@nestjs/common';
import request from 'supertest';
import {
  createLedgerApp,
  LedgerApp,
  resetWithFixedUser,
} from './support/ledger.js';

const GROUPS = '/api/v1/category-groups';

interface GroupBody {
  id: string;
  name: string;
  isIncome: boolean;
  categories: { id: string; name: string }[];
}

// The examples of the categories flow (documents/flows/categories.md), on the
// real application; what only later issues create through the API
// (transactions, payees, rules, template mappings, monthly budgets) is written
// at the data level through the scoped client (test/support/categories.ts).
describe('Categories (E2E)', () => {
  let ledger: LedgerApp;

  const createGroup = (name: string, isIncome = false) =>
    request(ledger.server).post(GROUPS).send({ name, isIncome });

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

  describe('category groups', () => {
    it('creates a group, trimmed, with no categories', async () => {
      const res = await createGroup('  Home ').expect(201);
      const body = res.body as GroupBody;
      expect(body).toMatchObject({
        name: 'Home',
        isIncome: false,
        categories: [],
      });
      expect(body.id).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('lists the groups by name ignoring case', async () => {
      await createGroup('home');
      await createGroup('Car');
      await createGroup('Income', true);
      const res = await request(ledger.server).get(GROUPS).expect(200);
      expect(
        (res.body as GroupBody[]).map((g) => [g.name, g.isIncome]),
      ).toEqual([
        ['Car', false],
        ['home', false],
        ['Income', true],
      ]);
    });

    it('requires isIncome when a group is created', async () => {
      const res = await request(ledger.server)
        .post(GROUPS)
        .send({ name: 'Home' })
        .expect(400);
      expect((res.body as { message: string }).message).toContain('isIncome');
    });
  });

  describe('CAT-9 · Duplicate group names', () => {
    it('refuses "Home" twice, and "home " too', async () => {
      await createGroup('Home').expect(201);
      const twice = await createGroup('Home').expect(409);
      expect(twice.body).toMatchObject({
        error: 'CATEGORY_GROUP_NAME_TAKEN',
        message: 'name: a category group with this name already exists',
      });
      const lower = await createGroup('home ').expect(409);
      expect((lower.body as { error: string }).error).toBe(
        'CATEGORY_GROUP_NAME_TAKEN',
      );
      const list = await request(ledger.server).get(GROUPS).expect(200);
      expect((list.body as GroupBody[]).map((g) => g.name)).toEqual(['Home']);
    });
  });
});
