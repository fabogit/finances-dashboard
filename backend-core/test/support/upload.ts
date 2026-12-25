import { connect, type AddressInfo, type Socket } from 'node:net';
import type { Server } from 'node:http';

/** The upload route of the test application. */
export const UPLOAD_URL = '/api/v1/test/upload';

/** 2 GiB: declared in `Content-Length`, never sent. */
export const FAR_OVER = 2 * 2 ** 30;

const portOf = (server: Server) => (server.address() as AddressInfo).port;

/** A form with one file of `size` bytes, as a browser sends it. */
export function fileForm(
  size: number,
  { field = 'file', name = 'a.xlsx' } = {},
): FormData {
  const form = new FormData();
  form.set(field, new Blob([Buffer.alloc(size)]), name);
  return form;
}

/** Sends a form as a browser does, its size declared. The server must listen. */
export async function upload(
  server: Server,
  body: BodyInit,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`http://127.0.0.1:${portOf(server)}${UPLOAD_URL}`, {
    method: 'POST',
    body,
    headers,
  });
  return { status: res.status, body: await res.json() };
}

/** The head of an upload written by hand, for what no client library sends. */
export function uploadHead(...headers: string[]): string {
  return [
    `POST ${UPLOAD_URL} HTTP/1.1`,
    'Host: localhost',
    'Content-Type: multipart/form-data; boundary=b',
    ...headers,
    '\r\n',
  ].join('\r\n');
}

/** One client connection, written by hand, that sees everything it receives. */
export class RawClient {
  received = '';
  /** The error the connection ended with, such as a reset. */
  error: NodeJS.ErrnoException | undefined;
  readonly closed: Promise<void>;
  /** Its own port, known once connected. */
  port = 0;
  private readonly socket: Socket;

  /** `reading: false` reads nothing until `read()`. */
  constructor(server: Server, { reading = true } = {}) {
    this.socket = connect(portOf(server), '127.0.0.1');
    this.socket.once('connect', () => (this.port = this.socket.localPort ?? 0));
    this.socket.on('error', (error) => (this.error = error));
    this.closed = new Promise((resolve) =>
      this.socket.once('close', () => resolve()),
    );
    if (reading) this.read();
  }

  /** Resolves when the system has taken the bytes, or the connection failed. */
  send(data: string | Buffer): Promise<void> {
    return new Promise((resolve) => this.socket.write(data, () => resolve()));
  }

  read(): void {
    this.socket.on('data', (data) => (this.received += data.toString()));
  }

  destroy(): void {
    this.socket.destroy();
  }

  /** The status of each response received, in order. */
  get statuses(): number[] {
    return [...this.received.matchAll(/HTTP\/1\.1 (\d+)/g)].map(([, code]) =>
      Number(code),
    );
  }

  /** The body of the last response, in JSON. */
  get body(): unknown {
    return JSON.parse(this.received.split('\r\n\r\n').at(-1) ?? '') as unknown;
  }
}

/**
 * The bytes the server has read from each connection, once it is closed, by
 * the port of the client (`RawClient.port`).
 */
export function countBytesRead(server: Server): Map<number, number> {
  const read = new Map<number, number>();
  server.on('connection', (socket: Socket) => {
    const port = socket.remotePort ?? 0;
    socket.once('close', () => read.set(port, socket.bytesRead));
  });
  return read;
}
