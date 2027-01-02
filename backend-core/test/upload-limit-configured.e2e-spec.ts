import { NestNodeApplication } from '@nestjs/platform-node';
import type { Server } from 'node:http';
import request from 'supertest';
import { createFullApp } from './create-app.js';
import { fileForm, upload } from './support/upload.js';

const MIB = 2 ** 20;

// In the environment, before AppModule reads it: what one line of .env does.
vi.hoisted(() => {
  vi.stubEnv('UPLOAD_MAX_BYTES', String(10 * 2 ** 20));
});

describe('Upload limit set to 10 MiB (E2E)', () => {
  let app: NestNodeApplication;
  let server: Server;

  beforeAll(async () => {
    app = await createFullApp();
    await app.listen(0, '127.0.0.1');
    server = app.getHttpServer();
  });

  afterAll(async () => {
    await app.close();
  });

  it('should accept 9 MiB and answer 413 to 11 MiB', async () => {
    expect(await upload(server, fileForm(9 * MIB))).toMatchObject({
      status: 201,
      body: { size: 9 * MIB },
    });
    expect(await upload(server, fileForm(11 * MIB))).toMatchObject({
      status: 413,
      body: { error: 'UPLOAD_TOO_LARGE' },
    });
  });

  // The limit of Multer, not only the one on the declared size.
  it('should apply it to the byte', async () => {
    expect((await upload(server, fileForm(10 * MIB))).status).toBe(201);
    expect((await upload(server, fileForm(10 * MIB + 1))).status).toBe(413);
  });

  it('should show it in the OpenAPI document', async () => {
    const { text } = await request(server).get('/docs-json').expect(200);

    expect(text).toContain('10 MiB');
    expect(text).not.toContain('5 MiB');
    // The limits of an import follow it (D-172).
    expect(text).toContain('at most 3000 rows');
    expect(text).toContain('over 3 MiB');
  });
});
