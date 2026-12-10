import { Server } from 'http';
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, Logger } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import request from 'supertest';
import { createApp } from './create-app.js';
import { TestAppModule } from './support/test-app.module.js';
import { createTestPrisma, resetDatabase } from './support/database.js';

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

// The seed creates the fixed user (#90). Without it the core still starts,
// with a warning, and creates nothing (D-48).
describe('The fixed user at startup (E2E)', () => {
  const prisma = createTestPrisma();
  const fixedUserId = process.env.FIXED_USER_ID ?? '';

  const startWarnings = async (): Promise<string[]> => {
    const warn = vi.spyOn(Logger.prototype, 'warn');
    const moduleFixture = await Test.createTestingModule({
      imports: [TestAppModule],
    }).compile();
    const app = await createApp(moduleFixture);
    await app.close();
    const messages = warn.mock.calls.map(([message]) => String(message));
    warn.mockRestore();
    return messages;
  };

  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.$disconnect();
  });

  it('should warn when the user does not exist, and not create it', async () => {
    const warnings = await startWarnings();

    expect(warnings).toContainEqual(expect.stringContaining(fixedUserId));
    expect(warnings).toContainEqual(expect.stringContaining('FIXED_USER_ID'));
    await expect(prisma.user.count()).resolves.toBe(0);
  });

  it('should not warn when the user exists', async () => {
    await prisma.user.create({ data: { id: fixedUserId } });

    const warnings = await startWarnings();

    expect(warnings).not.toContainEqual(expect.stringContaining(fixedUserId));
  });
});
