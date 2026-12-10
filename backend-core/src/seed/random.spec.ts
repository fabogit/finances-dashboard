import { createRandom } from './random.js';

describe('createRandom', () => {
  // The algorithm is part of the contract: a change of it changes every seeded
  // dataset (D-132). These values are mulberry32's own, written down once.
  it('gives the pinned sequence for a seed', () => {
    const r1 = createRandom(1);
    expect(Array.from({ length: 5 }, () => r1.next())).toEqual([
      0.6270739405881613, 0.002735721180215478, 0.5274470399599522,
      0.9810509674716741, 0.9683778982143849,
    ]);
    const r42 = createRandom(42);
    expect(Array.from({ length: 5 }, () => r42.next())).toEqual([
      0.6011037519201636, 0.44829055899754167, 0.8524657934904099,
      0.6697340414393693, 0.17481389874592423,
    ]);
  });

  it('gives the same sequence for the same seed and another one for another seed', () => {
    const a = createRandom(7);
    const b = createRandom(7);
    const c = createRandom(8);
    const seqA = Array.from({ length: 10 }, () => a.next());
    expect(Array.from({ length: 10 }, () => b.next())).toEqual(seqA);
    expect(Array.from({ length: 10 }, () => c.next())).not.toEqual(seqA);
  });

  it('keeps next() in [0, 1)', () => {
    const r = createRandom(3);
    for (let i = 0; i < 1000; i++) {
      const v = r.next();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('draws integers inside the inclusive bounds, both ends reachable', () => {
    const r = createRandom(5);
    const seen = new Set<number>();
    for (let i = 0; i < 500; i++) seen.add(r.int(2, 4));
    expect([...seen].sort((a, b) => a - b)).toEqual([2, 3, 4]);
  });

  it('picks an item of the list', () => {
    const r = createRandom(9);
    const items = ['a', 'b', 'c'] as const;
    for (let i = 0; i < 50; i++) expect(items).toContain(r.pick(items));
  });

  it('rejects an empty list and an inverted range', () => {
    const r = createRandom(1);
    expect(() => r.pick([])).toThrow();
    expect(() => r.int(5, 4)).toThrow();
  });
});
