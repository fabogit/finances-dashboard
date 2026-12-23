import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NodeAdapter } from '@nestjs/platform-node';
import request from 'supertest';
import { Server } from 'http';
import { TestAppModule } from './support/test-app.module.js';
import { configureApp } from '../src/app-setup.js';

// Unset for the whole file, before AppModule reads the environment: a value in
// the shell or in .env.local would hide the behaviour without one.
vi.hoisted(() => vi.stubEnv('CORS_ORIGIN', ''));

/** The origin of `ng serve`, another origin than the one of the core. */
const CLIENT_ORIGIN = 'http://localhost:4200';

// The headers helmet sets with the options of configureApp, on every response.
const expectSecurityHeaders = (res: request.Response) => {
  const csp = res.headers['content-security-policy'];
  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("script-src 'self' 'unsafe-inline' 'unsafe-eval'");
  expect(csp).toContain("style-src 'self' 'unsafe-inline' https:");
  expect(csp).toContain("img-src 'self' data: https:");
  expect(res.headers).toMatchObject({
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    'referrer-policy': 'no-referrer',
    'strict-transport-security': 'max-age=31536000; includeSubDomains',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'SAMEORIGIN',
  });
  expect(res.headers).not.toHaveProperty('x-powered-by');
};

// Built with NestFactory, as in main.ts: a TestingModule instantiates
// ServeStaticModule before the HTTP adapter exists, so it would serve nothing.
// TestAppModule adds the test-only routes, so that these tests depend on no
// domain module.
const startApp = async (corsOrigin?: string): Promise<INestApplication> => {
  const app = await NestFactory.create(TestAppModule, new NodeAdapter(), {
    logger: false,
    // A startup error fails the test with its stack, instead of aborting
    // the Vitest worker (Nest's default) with no message.
    abortOnError: false,
  });
  if (corsOrigin) app.get(ConfigService).set('CORS_ORIGIN', corsOrigin);
  configureApp(app);
  await app.init();
  return app;
};

const preflight = (server: Server, origin: string) =>
  request(server)
    .options('/api/v1/test/ping')
    .set('Origin', origin)
    .set('Access-Control-Request-Method', 'POST');

describe('Static assets (E2E)', () => {
  let app: INestApplication;
  let server: Server;

  beforeAll(async () => {
    app = await startApp();
    server = app.getHttpServer() as Server;
  });

  afterAll(async () => {
    await app.close();
  });

  it('/index.html (GET) - Should serve the API landing page', async () => {
    await request(server)
      .get('/index.html')
      .expect(200)
      .expect('Content-Type', /html/);
  });

  it('/ (GET) - Should serve the API landing page', async () => {
    const res = await request(server)
      .get('/')
      .expect(200)
      .expect('Content-Type', /html/);

    expect(res.text).toContain('<html');
  });

  it('/some/page (GET) - Should fall back to the API landing page', async () => {
    const res = await request(server)
      .get('/some/page')
      .expect(200)
      .expect('Content-Type', /html/);

    expect(res.text).toContain('<html');
  });

  it('/api/nonexistent (GET) - Should answer 404 in the global error format', async () => {
    const res = await request(server)
      .get('/api/nonexistent')
      .expect(404)
      .expect('Content-Type', /json/);

    expect(res.body).toEqual({
      statusCode: 404,
      timestamp: expect.any(String) as string,
      path: '/api/nonexistent',
      message: expect.any(String) as string,
      error: expect.any(String) as string,
    });
  });

  it('/api/v1/test/ping (GET) - Should reach the API route, not the static fallback', async () => {
    const res = await request(server)
      .get('/api/v1/test/ping')
      .expect(200)
      .expect('Content-Type', /json/);

    expect(res.body).toEqual({ ok: true });
  });

  it('Should send the security headers on an API response', async () => {
    const res = await request(server).get('/api/v1/test/ping').expect(200);

    expectSecurityHeaders(res);
  });

  it('Should send the security headers on a static file and the fallback', async () => {
    expectSecurityHeaders(await request(server).get('/').expect(200));
    expectSecurityHeaders(await request(server).get('/some/page').expect(200));
  });

  it('Should allow no other origin when CORS_ORIGIN is not set', async () => {
    const read = await request(server)
      .get('/api/v1/test/ping')
      .set('Origin', CLIENT_ORIGIN)
      .expect(200);
    const asked = await preflight(server, CLIENT_ORIGIN);

    expect(read.headers).not.toHaveProperty('access-control-allow-origin');
    expect(asked.headers).not.toHaveProperty('access-control-allow-origin');
    expect(asked.headers).not.toHaveProperty('access-control-allow-methods');
  });
});

describe('The origin of CORS_ORIGIN (E2E)', () => {
  let app: INestApplication;
  let server: Server;

  beforeAll(async () => {
    app = await startApp(CLIENT_ORIGIN);
    server = app.getHttpServer() as Server;
  });

  afterAll(async () => {
    await app.close();
  });

  it('Should be allowed to read an API response and to send every method', async () => {
    const read = await request(server)
      .get('/api/v1/test/ping')
      .set('Origin', CLIENT_ORIGIN)
      .expect(200);
    const asked = await preflight(server, CLIENT_ORIGIN).expect(204);

    expect(read.headers['access-control-allow-origin']).toBe(CLIENT_ORIGIN);
    expect(asked.headers['access-control-allow-origin']).toBe(CLIENT_ORIGIN);
    expect(asked.headers['access-control-allow-methods']).toBe(
      'GET,HEAD,PUT,PATCH,POST,DELETE',
    );
  });

  // The header names the allowed origin whoever asks: the browser compares it
  // with the page's own and keeps the response from any other.
  it('Should be the only one allowed', async () => {
    const res = await request(server)
      .get('/api/v1/test/ping')
      .set('Origin', 'http://other.example')
      .expect(200);

    expect(res.headers['access-control-allow-origin']).toBe(CLIENT_ORIGIN);
  });
});
