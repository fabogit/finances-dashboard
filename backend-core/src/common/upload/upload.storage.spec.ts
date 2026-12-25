import type { IncomingMessage } from 'node:http';
import { PassThrough } from 'node:stream';
import { uploadStorage } from './upload.storage.js';

describe('uploadStorage', () => {
  // Every piece kept is an object of its own, over a hundred bytes for one
  // byte of file: here the pieces share their memory, so one that was kept
  // instead of copied shows the last value.
  it('should copy each piece instead of keeping it', async () => {
    const stream = new PassThrough();
    const req = {
      headers: { 'content-length': '1000' },
    } as unknown as IncomingMessage;
    const stored = new Promise((resolve, reject) => {
      uploadStorage._handleFile(req, { stream }, (error, info) =>
        error ? reject(error) : resolve(info),
      );
    });
    const piece = Buffer.alloc(1);
    for (const letter of 'abc') {
      piece.write(letter);
      stream.emit('data', piece);
    }
    stream.emit('end');

    expect(await stored).toEqual({ buffer: Buffer.from('abc'), size: 3 });
  });
});
