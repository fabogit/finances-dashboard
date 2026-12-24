import { once } from 'node:events';
import { connect, type AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import { NestNodeApplication } from '@nestjs/platform-node';
import { Server } from 'http';
import request from 'supertest';
import { apiErrorSchema } from '../src/common/api-error.schema.js';
import { createFullApp } from './create-app.js';

// Unset for the whole file, before AppModule reads the environment: a value in
// the shell or in .env.local would hide the behaviour without one.
vi.hoisted(() => {
  vi.stubEnv('CORS_ORIGIN', '');
  vi.stubEnv('ALLOWED_HOSTS', '');
});

const PING_URL = '/api/v1/test/ping';

/** The API, the Swagger UI, its document, static files and their fallback. */
const EVERY_KIND_OF_PATH = [
  PING_URL,
  '/api/nonexistent',
  '/docs',
  '/docs-json',
  '/docs/swagger-ui-bundle.js',
  '/',
  '/index.html',
  '/some/page',
];

const expectRefused = (res: request.Response) => {
  expect(res.status).toBe(403);
  expect(apiErrorSchema.strict().parse(res.body)).toMatchObject({
    statusCode: 403,
    error: 'HOST_NOT_ALLOWED',
  });
  expect(res.headers).toHaveProperty('content-security-policy');
};

// A page that points its own domain at this machine is the same origin for the
// browser: only the Host header tells it apart (D-156). The names themselves
// are in src/common/allowed-hosts.spec.ts.
describe('Hosts (E2E)', () => {
  let app: NestNodeApplication;
  let server: Server;

  beforeAll(async () => {
    app = await createFullApp();
    server = app.getHttpServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  });

  afterAll(async () => {
    await app.close();
  });

  it.each(EVERY_KIND_OF_PATH)(
    'should refuse an unknown host on %s',
    async (url) => {
      const res = await request(server)
        .get(url)
        .set('Host', 'evil.example:3000');

      expectRefused(res);
      expect(res.body).toMatchObject({ path: url });
    },
  );

  it.each(['localhost:3000', '127.0.0.1', '[::1]:3000'])(
    'should answer %s, this machine, on every path',
    async (host) => {
      for (const url of EVERY_KIND_OF_PATH) {
        const res = await request(server).get(url).set('Host', host);

        expect(res.status, url).toBe(url === '/api/nonexistent' ? 404 : 200);
      }
    },
  );

  it('should refuse a write the browser takes for the same origin', async () => {
    const res = await request(server)
      .post('/api/v1/test/echo')
      .set({ Host: 'evil.example', 'Sec-Fetch-Site': 'same-origin' })
      .send({ name: 'P' });

    expectRefused(res);
  });

  it('should refuse before it reads the body', async () => {
    const res = await request(server)
      .post('/api/v1/test/echo')
      .set('Host', 'evil.example')
      .send({ name: 'x'.repeat(200 * 1024) });

    expectRefused(res);
  });

  it('should not believe X-Forwarded-Host', async () => {
    expectRefused(
      await request(server)
        .get(PING_URL)
        .set({ Host: 'evil.example', 'X-Forwarded-Host': 'localhost' }),
    );
    await request(server)
      .get(PING_URL)
      .set('X-Forwarded-Host', 'evil.example')
      .expect(200);
  });

  // HTTP/1.0 allows it; on HTTP/1.1 Node answers 400 before the application.
  it('should refuse a request with no Host', async () => {
    const socket = connect((server.address() as AddressInfo).port, '127.0.0.1');
    socket.end(`GET ${PING_URL} HTTP/1.0\r\n\r\n`);

    const answer = await text(socket);

    expect(answer).toMatch(/^HTTP\/1\.1 403 /);
    expect(answer).toContain('"error":"HOST_NOT_ALLOWED"');
  });
});

describe('Hosts with CORS_ORIGIN (E2E)', () => {
  const origin = 'http://localhost:4200';
  let app: NestNodeApplication;

  beforeAll(async () => {
    app = await createFullApp({ CORS_ORIGIN: origin });
  });

  afterAll(async () => {
    await app.close();
  });

  // CORS answers a preflight itself: the host comes first.
  it('should answer the preflight of the origin only to a known host', async () => {
    const preflight = (host: string) =>
      request(app.getHttpServer()).options(PING_URL).set({
        Host: host,
        Origin: origin,
        'Access-Control-Request-Method': 'POST',
      });

    expect((await preflight('localhost:3000')).status).toBe(204);
    expectRefused(await preflight('evil.example'));
  });
});

describe('Hosts with ALLOWED_HOSTS (E2E)', () => {
  let app: NestNodeApplication;
  let server: Server;

  beforeAll(async () => {
    app = await createFullApp({ ALLOWED_HOSTS: ['core.lan'] });
    server = app.getHttpServer();
  });

  afterAll(async () => {
    await app.close();
  });

  it.each(['core.lan', 'core.lan:3000', 'localhost'])(
    'should answer %s',
    async (host) => {
      for (const url of [PING_URL, '/docs', '/index.html']) {
        await request(server).get(url).set('Host', host).expect(200);
      }
    },
  );

  it('should still refuse any other', async () => {
    expectRefused(await request(server).get('/').set('Host', 'nas.lan'));
  });

  // Nothing about the name makes a page of another site its own.
  it('should still refuse a write from another site', async () => {
    const res = await request(server)
      .post('/api/v1/test/echo')
      .set({ Host: 'core.lan', 'Sec-Fetch-Site': 'cross-site' })
      .send({});

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ error: 'CROSS_SITE_REQUEST' });
  });
});
