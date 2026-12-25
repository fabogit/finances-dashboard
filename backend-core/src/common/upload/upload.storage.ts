import type { IncomingMessage } from 'node:http';
import type { Readable } from 'node:stream';
import type { UploadedFileData } from './uploaded-file.js';

type StoredFile = Pick<UploadedFileData, 'buffer' | 'size'>;

/**
 * Where Multer puts the file: one buffer of the declared size, which the
 * interceptor has already checked. Multer's own memory storage keeps each
 * piece as it arrives, and the client decides how it is cut: sent a byte at a
 * time, a file took over a hundred times its size.
 */
export const uploadStorage = {
  _handleFile(
    req: IncomingMessage,
    { stream }: { stream: Readable },
    callback: (error: Error | null, file?: StoredFile) => void,
  ): void {
    const buffer = Buffer.alloc(Number(req.headers['content-length']));
    let size = 0;
    stream.on('data', (piece: Buffer) => {
      size += piece.copy(buffer, size);
    });
    stream.on('end', () =>
      callback(null, { buffer: buffer.subarray(0, size), size }),
    );
  },

  _removeFile(
    _req: IncomingMessage,
    file: Partial<StoredFile>,
    callback: (error: null) => void,
  ): void {
    delete file.buffer;
    callback(null);
  },
};
