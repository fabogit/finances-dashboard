import type { IncomingMessage, ServerResponse } from 'node:http';
import { PassThrough } from 'node:stream';
import { closeAfterReply } from './close-unread.js';

describe('closeAfterReply', () => {
  const MAX_BYTES = 100;

  const refuse = (req = new PassThrough()) => {
    const end = vi.fn();
    const write = vi.fn();
    const setHeader = vi.fn();
    const res = { setHeader, write, end } as unknown as ServerResponse;
    closeAfterReply(req as unknown as IncomingMessage, res, MAX_BYTES);
    return { req, res, end, write, setHeader };
  };

  /** Lets the streams deliver, with the timers still. */
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should send the answer at once and end it 5 s later', () => {
    const { res, end, write, setHeader } = refuse();
    expect(setHeader).toHaveBeenCalledWith('Connection', 'close');

    res.end('answer');
    expect(write).toHaveBeenCalledWith('answer');
    vi.advanceTimersByTime(4999);
    expect(end).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(end).toHaveBeenCalledTimes(1);
  });

  it('should end it once more than the limit was thrown away', async () => {
    const { req, res, end } = refuse();
    res.end('answer');

    req.write(Buffer.alloc(MAX_BYTES));
    await settle();
    expect(end).not.toHaveBeenCalled();

    req.write(Buffer.alloc(1));
    await settle();
    expect(end).toHaveBeenCalledTimes(1);
    vi.runAllTimers();
    expect(end).toHaveBeenCalledTimes(1);
  });

  it('should end it when the body is over', async () => {
    const { req, res, end } = refuse();
    res.end('answer');
    req.end('x');
    await settle();

    expect(end).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('should end it when the client goes away', async () => {
    const { req, res, end } = refuse();
    res.end('answer');
    req.destroy();
    await settle();

    expect(end).toHaveBeenCalledTimes(1);
  });

  // A small body in JSON: the parser has read it before the route.
  it('should end it at once when the body was read already', async () => {
    const req = new PassThrough();
    req.end();
    req.resume();
    await settle();
    const { res, end } = refuse(req);
    res.end('answer');

    expect(end).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
