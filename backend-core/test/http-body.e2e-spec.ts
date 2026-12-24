import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Server } from 'http';
import { TestAppModule } from './support/test-app.module.js';
import { createApp, createFullApp } from './create-app.js';

/** A route that exists only in the test application. */
const ECHO_URL = '/api/v1/test/echo';

/** The JSON body parser's default limit, the same on Express and Node. */
const BODY_LIMIT_BYTES = 100 * 1024;

// Pins how a JSON body is parsed across HTTP adapters (#88).
describe('HTTP body parsing (E2E)', () => {
  let app: INestApplication;
  let server: Server;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [TestAppModule],
    }).compile();

    app = await createApp(moduleFixture);

    server = app.getHttpServer() as Server;
  });

  afterAll(async () => {
    await app.close();
  });

  /**
   * The body parser's errors carry the reason phrase of their status as the
   * `error` code, like Nest's built-in exceptions (#98).
   */
  const expectError = (body: unknown, statusCode: number, error: string) => {
    expect(body).toEqual({
      statusCode,
      timestamp: expect.any(String) as string,
      path: ECHO_URL,
      message: expect.any(String) as string,
      error,
    });
  };

  it('Should answer 413 to a JSON body over 100 kb', async () => {
    const res = await request(server)
      .post(ECHO_URL)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ name: 'x'.repeat(BODY_LIMIT_BYTES) }))
      .expect(413);

    expectError(res.body, 413, 'Payload Too Large');
  });

  it('Should answer 415 to a body with an unsupported content encoding', async () => {
    const res = await request(server)
      .post(ECHO_URL)
      .set('Content-Type', 'application/json')
      .set('Content-Encoding', 'foo')
      .send('{"name":"P"}')
      .expect(415);

    expectError(res.body, 415, 'Unsupported Media Type');
  });

  it('Should answer 400 to malformed JSON', async () => {
    const res = await request(server)
      .post(ECHO_URL)
      .set('Content-Type', 'application/json')
      .send('{"name": ')
      .expect(400);

    expectError(res.body, 400, 'Bad Request');
  });

  // Express accepted these keys; the Node adapter rejects them (ADR-0011).
  it.each([
    ['__proto__', '{"name":"P","type":"NEEDS","__proto__":{"isSystem":true}}'],
    [
      'constructor.prototype',
      '{"name":"P","type":"NEEDS","constructor":{"prototype":{"isSystem":true}}}',
    ],
  ])('Should answer 400 to a JSON body with a %s key', async (_key, body) => {
    const res = await request(server)
      .post(ECHO_URL)
      .set('Content-Type', 'application/json')
      .send(body)
      .expect(400);

    expectError(res.body, 400, 'Bad Request');
  });
});

// The core parses JSON only (D-156): a form is what a page of another site can
// send without asking. On both ways a test builds the application, so that
// neither turns the form parser of the adapter back on.
describe.each([
  [
    'createApp',
    async () =>
      createApp(
        await Test.createTestingModule({ imports: [TestAppModule] }).compile(),
      ),
  ],
  ['createFullApp, as main.ts', () => createFullApp()],
])('Form bodies (E2E), %s', (_, build) => {
  let app: INestApplication;
  let server: Server;

  beforeAll(async () => {
    app = await build();
    server = app.getHttpServer() as Server;
  });

  afterAll(async () => {
    await app.close();
  });

  const postForm = (url: string, body: string) =>
    request(server)
      .post(url)
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send(body);

  it('Should not parse a URL-encoded body', async () => {
    const res = await postForm(ECHO_URL, 'name=P').expect(201);

    expect(res.text).toBe('');
  });

  it('Should answer 400 to a URL-encoded body on a route that needs one', async () => {
    const res = await postForm(
      '/api/v1/test/validated/zod',
      'name=P&amount=1',
    ).expect(400);

    expect(res.body).toMatchObject({
      statusCode: 400,
      message: 'Invalid input: expected object, received undefined',
    });
  });

  // Not a 413 any more: a body no parser reads has no limit to pass.
  it('Should not read a URL-encoded body over 100 kb', async () => {
    const res = await postForm(
      ECHO_URL,
      `name=${'x'.repeat(BODY_LIMIT_BYTES)}`,
    ).expect(201);

    expect(res.text).toBe('');
  });

  it('Should still parse a JSON body, up to 100 kb', async () => {
    const res = await request(server)
      .post(ECHO_URL)
      .send({ name: 'P' })
      .expect(201);
    expect(res.body).toEqual({ name: 'P' });

    await request(server)
      .post(ECHO_URL)
      .send({ name: 'x'.repeat(BODY_LIMIT_BYTES) })
      .expect(413);
  });
});
