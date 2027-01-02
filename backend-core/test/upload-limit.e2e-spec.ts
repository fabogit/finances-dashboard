import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestNodeApplication } from '@nestjs/platform-node';
import type { Server } from 'node:http';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { apiErrorSchema } from '../src/common/api-error.schema.js';
import { formatUploadLimit } from '../src/common/upload/upload-limit.js';
import { UPLOAD_FORM_MARGIN_BYTES } from '../src/common/upload/upload.constants.js';
import { createFullApp } from './create-app.js';
import {
  countBytesRead,
  FAR_OVER,
  fileForm,
  RawClient,
  upload,
  UPLOAD_URL,
  uploadHead,
} from './support/upload.js';

// Unset for the whole file, before AppModule reads the environment: a value in
// the shell or in .env.local would hide the default.
vi.hoisted(() => {
  vi.stubEnv('UPLOAD_MAX_BYTES', '');
});

/** Instead of 5 s: only a client that never closes waits for it. */
const DISCARD_TIMEOUT_MS = vi.hoisted(() => 300);
vi.mock('../src/common/upload/upload.constants.js', async (original) => ({
  ...(await original<object>()),
  UPLOAD_DISCARD_TIMEOUT_MS: DISCARD_TIMEOUT_MS,
}));

const MIB = 2 ** 20;

const FORM_TYPE = { 'Content-Type': 'multipart/form-data; boundary=b' };
const MULTIPART = { 'Content-Type': 'multipart/form-data' };
const MIXED = { 'Content-Type': 'multipart/mixed; boundary=b' };

const expectError = (body: unknown, statusCode: number, error: string) => {
  expect(apiErrorSchema.strict().parse(body)).toMatchObject({
    statusCode,
    error,
    path: UPLOAD_URL,
  });
};

// The upload piece of the core (#142), on a route of the test application.
describe('Upload limit (E2E)', () => {
  let app: NestNodeApplication;
  let server: Server;
  let limit: number;
  let bytesRead: Map<number, number>;

  beforeAll(async () => {
    app = await createFullApp();
    await app.listen(0, '127.0.0.1');
    server = app.getHttpServer();
    limit = app.get(ConfigService).get('UPLOAD_MAX_BYTES') as number;
    bytesRead = countBytesRead(server);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  describe('the size of the file', () => {
    it('should accept a file of exactly the limit, whatever its name', async () => {
      const name = `${'è'.repeat(125)}.xlsx`;

      expect(await upload(server, fileForm(limit, { name }))).toEqual({
        status: 201,
        body: { name, size: limit },
      });
    });

    it('should answer 413 to one byte more', async () => {
      const { status, body } = await upload(server, fileForm(limit + 1));

      expect(status).toBe(413);
      expectError(body, 413, 'UPLOAD_TOO_LARGE');
    });

    it('should leave room for the text fields of the form, up to the margin', async () => {
      const form = fileForm(limit);
      form.set('note', 'x'.repeat(1000));
      expect((await upload(server, form)).status).toBe(201);

      form.set('note', 'x'.repeat(UPLOAD_FORM_MARGIN_BYTES));
      const { status, body } = await upload(server, form);
      expect(status).toBe(413);
      expectError(body, 413, 'UPLOAD_TOO_LARGE');
    });

    // Refusing it is up to the route, which knows what the file must be.
    it('should accept an empty file', async () => {
      expect(await upload(server, fileForm(0))).toEqual({
        status: 201,
        body: { name: 'a.xlsx', size: 0 },
      });
    });
  });

  describe('the declared size', () => {
    it('should answer 413 to a size far over the limit, before the body comes', async () => {
      const client = new RawClient(server);
      await client.send(uploadHead(`Content-Length: ${FAR_OVER}`));
      await client.closed;

      expect(client.statuses).toEqual([413]);
      expectError(client.body, 413, 'UPLOAD_TOO_LARGE');
      expect(client.received).toMatch(/^connection: close\r$/im);
      expect(client.error).toBeUndefined();
    });

    // Refused with nothing sent: Multer would wait for the form. The margin is
    // written out, so that a wider one fails here.
    it('should refuse from the first byte over the margin', async () => {
      const client = new RawClient(server);
      await client.send(uploadHead(`Content-Length: ${limit + 64 * 1024 + 1}`));
      await client.closed;

      expect(client.statuses).toEqual([413]);
    });

    // One mistake, one answer: from the declared size or from the file.
    it('should give the same message as a file one byte over', async () => {
      const client = new RawClient(server);
      await client.send(uploadHead(`Content-Length: ${FAR_OVER}`));
      await client.closed;
      const { body } = await upload(server, fileForm(limit + 1));

      const { message } = apiErrorSchema.parse(body);
      expect(message).toContain(formatUploadLimit(limit));
      expect(apiErrorSchema.parse(client.body).message).toBe(message);
    });

    it.each([
      ['a body sent in chunks', ['Transfer-Encoding: chunked'], '0\r\n\r\n'],
      ['no body at all', [], ''],
    ])('should answer 411 to %s', async (_, headers, rest) => {
      const client = new RawClient(server);
      await client.send(uploadHead(...headers) + rest);
      await client.closed;

      expect(client.statuses).toEqual([411]);
      expectError(client.body, 411, 'UPLOAD_LENGTH_REQUIRED');
    });

    // curl asks first when the file is large. Node says to go on by itself.
    it('should answer 413 to a client that waits for 100 Continue', async () => {
      const client = new RawClient(server);
      await client.send(
        uploadHead(`Content-Length: ${FAR_OVER}`, 'Expect: 100-continue'),
      );
      await client.closed;

      expect(client.statuses).toEqual([100, 413]);
    });

    it('should refuse on a connection that has already uploaded a file', async () => {
      const form =
        '--b\r\nContent-Disposition: form-data; name="file"; filename="a.csv"\r\n\r\nx\r\n--b--\r\n';
      const client = new RawClient(server);
      await client.send(uploadHead(`Content-Length: ${form.length}`) + form);
      await vi.waitFor(() => expect(client.statuses).toEqual([201]));
      await client.send(uploadHead(`Content-Length: ${FAR_OVER}`));
      await client.closed;

      expect(client.statuses).toEqual([201, 413]);
    });

    it('should leave the refusal of another site first (D-156)', async () => {
      const client = new RawClient(server);
      await client.send(
        uploadHead(`Content-Length: ${FAR_OVER}`, 'Sec-Fetch-Site: cross-site'),
      );
      await vi.waitFor(() => expect(client.statuses).toEqual([403]));
      client.destroy();
    });
  });

  describe('the connection of a refused upload', () => {
    // Closed at once, the connection would be reset while the client sends.
    it.each([
      [413, `Content-Length: ${FAR_OVER}`, Buffer.alloc(MIB)],
      [
        411,
        'Transfer-Encoding: chunked',
        Buffer.concat([
          Buffer.from('100000\r\n'),
          Buffer.alloc(MIB),
          Buffer.from('\r\n'),
        ]),
      ],
    ])(
      'should give the %i to a client that sends 3 MiB before it reads',
      async (status, header, chunk) => {
        const client = new RawClient(server, { reading: false });
        await client.send(uploadHead(header));
        for (let i = 0; i < 3; i++) await client.send(chunk);
        expect(client.error).toBeUndefined();
        client.read();
        await client.closed;

        expect(client.error).toBeUndefined();
        expect(client.statuses).toEqual([status]);
      },
    );

    it('should stop reading a client that never stops sending', async () => {
      const client = new RawClient(server);
      await client.send(uploadHead(`Content-Length: ${FAR_OVER}`));
      const chunk = Buffer.alloc(MIB);
      let sent = 0;
      while (!client.error && sent < 20 * limit) {
        await client.send(chunk);
        sent += chunk.length;
      }
      await client.closed;

      expect(client.statuses).toEqual([413]);
      await vi.waitFor(() => expect(bytesRead.has(client.port)).toBe(true));
      expect(bytesRead.get(client.port)).toBeLessThan(2 * limit);
    });

    it('should close it on a client that sends slowly and without end', async () => {
      const client = new RawClient(server);
      await client.send(uploadHead('Transfer-Encoding: chunked'));
      const timer = setInterval(() => void client.send('1\r\nx\r\n'), 20);
      await client.closed;
      clearInterval(timer);

      expect(client.statuses).toEqual([411]);
    });
  });

  describe('a request without one file in the field', () => {
    const twoFiles = () => {
      const form = fileForm(1);
      form.append('file', new Blob(['x']), 'b.xlsx');
      return form;
    };
    const longText = () => {
      const form = fileForm(1);
      form.set('note', 'x'.repeat(UPLOAD_FORM_MARGIN_BYTES + 1));
      return form;
    };
    const textOnly = () => {
      const form = new FormData();
      form.set('file', 'not a file');
      return form;
    };

    it.each([
      ['a file in another field', () => fileForm(1, { field: 'other' }), {}],
      ['two files', twoFiles, {}],
      ['a text field', textOnly, {}],
      ['a text over the margin', longText, {}],
      ['a form cut short', () => '--b', FORM_TYPE],
      ['an empty form', () => '--b--\r\n', FORM_TYPE],
      ['no body', () => '', FORM_TYPE],
      ['a form with no boundary', () => 'x', MULTIPART],
      ['another kind of multipart', () => '--b--\r\n', MIXED],
      ['a file sent with no form', () => 'a,b', { 'Content-Type': 'text/csv' }],
      ['JSON', () => '{}', { 'Content-Type': 'application/json' }],
    ])('should answer 400 to %s', async (_, body, headers) => {
      const res = await upload(server, body(), headers);

      expect(res.status).toBe(400);
      expectError(res.body, 400, 'Bad Request');
      expect(res.body).toMatchObject({
        message: expect.stringContaining('`file`') as string,
      });
    });

    // Multer repeats the name in its error, line breaks included.
    it('should write no name of a field in the message, nor in the log', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn');

      const res = await upload(
        server,
        fileForm(1, { field: 'a\nFAKE LOG LINE' }),
      );

      expect(warn).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(warn.mock.calls)).not.toContain('FAKE');
      expect(JSON.stringify(res.body)).not.toContain('FAKE');
    });

    it('should not take a client that goes away for a server error', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn');
      const error = vi.spyOn(Logger.prototype, 'error');
      const client = new RawClient(server);
      await client.send(uploadHead('Content-Length: 1000') + '--b\r\n');
      client.destroy();

      await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
      expect(error).not.toHaveBeenCalled();
    });
  });

  describe('the OpenAPI document', () => {
    it('should give the errors of the upload, with the configured limit', async () => {
      const res = await request(server).get('/docs-json').expect(200);
      const { paths } = res.body as {
        paths: Record<
          string,
          {
            post: {
              requestBody: { content: object };
              responses: Record<
                string,
                { description: string; content: object }
              >;
            };
          }
        >;
      };
      const { requestBody, responses } = paths[UPLOAD_URL].post;

      expect(requestBody.content).toHaveProperty(['multipart/form-data']);
      expect(Object.keys(responses)).toEqual(['201', '400', '411', '413']);
      expect(responses['411'].description).toContain('UPLOAD_LENGTH_REQUIRED');
      expect(responses['413'].description).toContain('UPLOAD_TOO_LARGE');
      expect(responses['413'].description).toContain(formatUploadLimit(limit));
      for (const status of ['411', '413']) {
        expect(responses[status].content).toEqual({
          'application/json': {
            schema: { $ref: '#/components/schemas/ApiError' },
          },
        });
      }
    });
  });

  it('should have no upload route in the application itself', async () => {
    const core = await createFullApp({}, AppModule);
    try {
      const coreServer: Server = core.getHttpServer();
      await request(coreServer).post(UPLOAD_URL).expect(404);
      const { text } = await request(coreServer).get('/docs-json').expect(200);
      expect(text).not.toContain('/test/');
    } finally {
      await core.close();
    }
  });
});
