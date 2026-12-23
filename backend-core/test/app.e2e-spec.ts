import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { AppModule } from '../src/app.module.js';
import { createApp } from './create-app.js';

describe('Application (E2E)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = await createApp(moduleFixture);
  });

  afterAll(async () => {
    await app.close();
  });

  // The end-to-end tests must never run on the development database.
  it('Should be configured with the TEST database', () => {
    const dbUrl = process.env.DATABASE_URL;
    expect(dbUrl).toContain('finance_test_db');
  });
});
