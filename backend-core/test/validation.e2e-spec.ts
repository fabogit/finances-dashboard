import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Server } from 'http';
import { TestAppModule } from './support/test-app.module.js';
import { createApp } from './create-app.js';

// Inputs and responses go through Standard Schema where a route declares a
// schema, and through class-validator where a route takes a DTO class: the
// two run side by side until #96 rebuilds the science client (ADR-0010).
describe('Validation (E2E)', () => {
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

  describe('class-validator DTO', () => {
    const url = '/api/v1/test/validated/class';

    it('Should accept a valid body', async () => {
      const body = { transactions: [], std_deviation_threshold: 0.2 };
      const res = await request(server).post(url).send(body).expect(201);
      expect(res.body).toEqual(body);
    });

    it('Should answer 400 with the class-validator message to an invalid body', async () => {
      const res = await request(server)
        .post(url)
        .send({ transactions: [], std_deviation_threshold: 'high' })
        .expect(400);
      expect(res.body).toMatchObject({
        statusCode: 400,
        error: 'Bad Request',
        message: expect.stringContaining(
          'std_deviation_threshold must be a number',
        ) as string,
      });
    });
  });

  describe('Zod schema', () => {
    const url = '/api/v1/test/validated/zod';

    it('Should accept a valid body and shape the response with its schema', async () => {
      const res = await request(server)
        .post(url)
        .send({ name: ' Fineco ', amount: 100000, unknown: true })
        .expect(201);
      // The body schema trims and drops unknown fields; the response schema
      // drops what the handler added.
      expect(res.body).toEqual({ name: 'Fineco', amount: 100000 });
    });

    it('Should answer 400 naming the field to an invalid body', async () => {
      const res = await request(server)
        .post(url)
        .send({ name: 'Fineco', amount: 12.5 })
        .expect(400);
      expect(res.body).toMatchObject({
        statusCode: 400,
        error: 'Bad Request',
        message: expect.stringMatching(/^amount: /) as string,
      });
    });

    it('Should answer 500 to a response that breaks its schema', async () => {
      const error = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const res = await request(server)
        .post('/api/v1/test/validated/zod-broken-response')
        .expect(500);
      expect(res.body).toMatchObject({
        statusCode: 500,
        message: 'Internal server error',
      });
      error.mockRestore();
    });
  });
});
