import { YIELD_AFTER_MS, yielding } from './yielding.js';

/** Keeps the event loop busy. */
const work = (ms: number) => {
  const end = performance.now() + ms;
  while (performance.now() < end);
};

describe('yielding', () => {
  it('lets other work run once the time is spent', async () => {
    const breathe = yielding();
    let others = 0;
    setImmediate(() => (others += 1));
    work(YIELD_AFTER_MS + 5);
    await breathe();
    expect(others).toBe(1);
  });

  it('goes straight on before that', async () => {
    const breathe = yielding();
    let others = 0;
    setImmediate(() => (others += 1));
    await breathe();
    expect(others).toBe(0);
  });

  it('counts again from each pause', async () => {
    const breathe = yielding();
    work(YIELD_AFTER_MS + 5);
    await breathe();
    let others = 0;
    setImmediate(() => (others += 1));
    await breathe();
    expect(others).toBe(0);
  });
});
