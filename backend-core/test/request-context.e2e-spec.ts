import { Server } from 'http';
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import request from 'supertest';
import { createApp } from './create-app.js';
import { TestAppModule } from './support/test-app.module.js';

// Until authentication exists, every request runs as the fixed user of the
// configuration (D-48): a middleware puts it in the request context.
describe('Request context (E2E)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [TestAppModule],
    }).compile();

    app = await createApp(moduleFixture);
  });

  afterAll(async () => {
    await app.close();
  });

  it('should put FIXED_USER_ID in the context of every request', async () => {
    const fixedUserId = process.env.FIXED_USER_ID;
    expect(fixedUserId).toBeDefined();

    const server = app.getHttpServer() as Server;
    const [first, second] = await Promise.all([
      request(server).get('/api/v1/test/whoami').expect(200),
      request(server).get('/api/v1/test/whoami').expect(200),
    ]);

    expect(first.body).toEqual({ userId: fixedUserId });
    expect(second.body).toEqual({ userId: fixedUserId });
  });

  it('should have no user outside a request', () => {
    const cls = app.get(ClsService);

    expect(cls.isActive()).toBe(false);
    expect(cls.get('userId')).toBeUndefined();
  });
});
