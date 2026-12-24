import { NestNodeApplication } from '@nestjs/platform-node';
import { PrismaClient } from '@prisma/client';
import { Server } from 'http';
import request from 'supertest';
import { apiErrorSchema } from '../src/common/api-error.schema.js';
import { createFullApp } from './create-app.js';
import { createTestPrisma } from './support/database.js';
import { FIXED_USER_ID, resetWithFixedUser } from './support/ledger.js';

// Unset for the whole file, before AppModule reads the environment: a value in
// the shell or in .env.local would hide the behaviour without one.
vi.hoisted(() => {
  vi.stubEnv('CORS_ORIGIN', '');
  vi.stubEnv('ALLOWED_HOSTS', '');
});

/** The origin of `ng serve`: the same site as the core, another origin. */
const CLIENT_ORIGIN = 'http://localhost:4200';
const OTHER_ORIGIN = 'https://other.example';

/** What a browser adds to a form that a page of another site sends. */
const CROSS_SITE = { Origin: OTHER_ORIGIN, 'Sec-Fetch-Site': 'cross-site' };

const ECHO_URL = '/api/v1/test/echo';

const expectRefused = (res: request.Response, code: string) => {
  expect(res.status).toBe(403);
  expect(apiErrorSchema.strict().parse(res.body)).toMatchObject({
    statusCode: 403,
    error: code,
  });
  // Before the refusal: a 403 has the security headers of any other answer.
  expect(res.headers).toHaveProperty('content-security-policy');
  expect(res.headers).toMatchObject({ 'x-content-type-options': 'nosniff' });
};

describe('Writes from other sites (E2E)', () => {
  let app: NestNodeApplication;
  let server: Server;
  let db: PrismaClient;

  beforeAll(async () => {
    app = await createFullApp();
    server = app.getHttpServer();
    db = createTestPrisma();
  });

  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });

  const post = (headers: Record<string, string>, url = ECHO_URL) =>
    request(server).post(url).set(headers).send({ name: 'P' });

  describe('the deletion of a category', () => {
    let deletionUrl: string;
    let targetId: string;

    /** The rows a deletion would change. */
    const rows = async () => ({
      categories: await db.category.findMany({ orderBy: { id: 'asc' } }),
      transactions: await db.transaction.findMany({ orderBy: { id: 'asc' } }),
    });

    beforeEach(async () => {
      await resetWithFixedUser(db);
      const create = async (url: string, body: object): Promise<string> => {
        const res = await request(server).post(url).send(body).expect(201);
        return (res.body as { id: string }).id;
      };
      const groupId = await create('/api/v1/category-groups', {
        name: 'Food',
        isIncome: false,
      });
      const categoryId = await create('/api/v1/categories', {
        groupId,
        name: 'Groceries',
      });
      targetId = await create('/api/v1/categories', { groupId, name: 'Rent' });
      const accountId = await create('/api/v1/accounts', {
        name: 'Checking',
        type: 'CHECKING',
        isOnBudget: true,
        startingBalance: { amount: 100000, date: '2026-01-01' },
      });
      await create('/api/v1/transactions', {
        accountId,
        categoryId,
        date: '2026-02-01',
        amount: -2500,
      });
      deletionUrl = `/api/v1/categories/${categoryId}/deletion`;
    });

    // Sent by the browser with no question first: a form, a multipart form
    // and a request with no body.
    it.each(['cross-site', 'same-site'])(
      'should be refused to a page that is %s, whatever the body, and change nothing',
      async (site) => {
        const before = await rows();
        const headers = { Origin: OTHER_ORIGIN, 'Sec-Fetch-Site': site };

        expectRefused(
          await request(server)
            .post(deletionUrl)
            .set(headers)
            .type('form')
            .send({ targetCategoryId: targetId }),
          'CROSS_SITE_REQUEST',
        );
        expectRefused(
          await request(server)
            .post(deletionUrl)
            .set(headers)
            .field('targetCategoryId', targetId),
          'CROSS_SITE_REQUEST',
        );
        expectRefused(
          await request(server).post(deletionUrl).set(headers),
          'CROSS_SITE_REQUEST',
        );

        expect(await rows()).toEqual(before);
      },
    );

    it('should not read a form with neither header, and change nothing', async () => {
      const before = await rows();

      await request(server)
        .post(deletionUrl)
        .type('form')
        .send({ targetCategoryId: targetId })
        .expect(400);

      expect(await rows()).toEqual(before);
    });

    it('should be accepted from the page of the core', async () => {
      await request(server)
        .post(deletionUrl)
        .set('Sec-Fetch-Site', 'same-origin')
        .send({ targetCategoryId: targetId })
        .expect(200);

      const { categories, transactions } = await rows();
      expect(categories.map(({ name, userId }) => [name, userId])).toEqual([
        ['Rent', FIXED_USER_ID],
      ]);
      expect(
        transactions.filter((t) => t.categoryId === targetId),
      ).toHaveLength(1);
    });
  });

  it.each([
    ['neither header, as curl', {}],
    ['a page of the core', { 'Sec-Fetch-Site': 'same-origin' }],
    ['the user, with no page', { 'Sec-Fetch-Site': 'none' }],
    [
      'a page of the core that hides its origin',
      { 'Sec-Fetch-Site': 'same-origin', Origin: 'null' },
    ],
  ])('should accept a write from %s', async (_, headers) => {
    await post(headers).expect(201);
  });

  it.each([
    ['another site', CROSS_SITE],
    [
      'another port of this machine',
      { Origin: CLIENT_ORIGIN, 'Sec-Fetch-Site': 'same-site' },
    ],
    ['a value no browser sends', { 'Sec-Fetch-Site': 'other' }],
    ['another origin, with no Sec-Fetch-Site', { Origin: OTHER_ORIGIN }],
    ['a hidden origin, with no Sec-Fetch-Site', { Origin: 'null' }],
  ])('should refuse a write from %s', async (_, headers) => {
    expectRefused(await post(headers), 'CROSS_SITE_REQUEST');
  });

  // A browser sends no Sec-Fetch-Site to an http address that is not this
  // machine's: the origin is compared with the host. The scheme is not, since
  // the core does not see the HTTPS of a proxy in front of it.
  it.each([
    ['http://localhost:3000', 'localhost:3000', 201],
    ['http://localhost', 'localhost', 201],
    ['https://localhost', 'localhost', 201],
    ['https://localhost', 'localhost:443', 201],
    ['http://localhost:4200', 'localhost:3000', 403],
    ['http://127.0.0.1:3000', 'localhost:3000', 403],
  ])(
    'should compare the origin %s with the host %s: %i',
    async (origin, host, status) => {
      const res = await post({ Origin: origin, Host: host });

      expect(res.status).toBe(status);
    },
  );

  it.each(['put', 'patch', 'delete'] as const)(
    'should refuse a %s too',
    async (method) => {
      expectRefused(
        await request(server)[method](ECHO_URL).set(CROSS_SITE),
        'CROSS_SITE_REQUEST',
      );
    },
  );

  it.each(['/some/page', '/docs', '/index.html', '/api/nonexistent'])(
    'should refuse a write to %s in the global error format',
    async (url) => {
      const res = await post(CROSS_SITE, url);

      expectRefused(res, 'CROSS_SITE_REQUEST');
      expect(res.body).toMatchObject({ path: url });
    },
  );

  it('should refuse before it reads the body', async () => {
    const res = await request(server)
      .post(ECHO_URL)
      .set(CROSS_SITE)
      .send({ name: 'x'.repeat(200 * 1024) });

    expectRefused(res, 'CROSS_SITE_REQUEST');
  });

  // Reading is not a write: CORS keeps the answer from the page (D-148).
  it('should answer a read of another site, with no CORS header', async () => {
    const res = await request(server)
      .get('/api/v1/test/ping')
      .set(CROSS_SITE)
      .expect(200);

    expect(res.headers).not.toHaveProperty('access-control-allow-origin');
  });
});

describe('Writes with CORS_ORIGIN (E2E)', () => {
  const statusOf = async (
    corsOrigin: string,
    headers: Record<string, string>,
  ) => {
    const app = await createFullApp({ CORS_ORIGIN: corsOrigin });
    try {
      const server: Server = app.getHttpServer();
      const res = await request(server).post(ECHO_URL).set(headers).send({});
      return res.status;
    } finally {
      await app.close();
    }
  };

  it.each([
    [{ Origin: CLIENT_ORIGIN, 'Sec-Fetch-Site': 'same-site' }, 201],
    [{ Origin: CLIENT_ORIGIN }, 201],
    [CROSS_SITE, 403],
    [{ Origin: 'http://localhost:4201', 'Sec-Fetch-Site': 'same-site' }, 403],
    [{ Origin: 'null', 'Sec-Fetch-Site': 'cross-site' }, 403],
    [{ 'Sec-Fetch-Site': 'cross-site' }, 403],
  ])(
    'should trust only the origin it names: %j, %i',
    async (headers, status) => {
      expect(await statusOf(CLIENT_ORIGIN, headers)).toBe(status);
    },
  );

  it('should accept every page with *', async () => {
    expect(await statusOf('*', CROSS_SITE)).toBe(201);
    expect(await statusOf('*', { Origin: 'null' })).toBe(201);
  });
});
