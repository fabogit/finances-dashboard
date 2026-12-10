/** A source of pseudo-random numbers that a seed fully determines. */
export interface Random {
  /** A number in [0, 1). */
  next(): number;
  /** A whole number between `min` and `max`, both included. */
  int(min: number, max: number): number;
  /** One of the items, each equally likely. */
  pick<T>(items: readonly T[]): T;
  /** `true` with the given probability, from 0 to 1. */
  chance(probability: number): boolean;
}

/**
 * A pseudo-random generator that gives the same sequence for the same seed
 * (D-132). It is mulberry32, a few lines with no dependency, whose sequence
 * never changes: the first values for each seed are pinned in `random.spec.ts`,
 * because a different algorithm would change every seeded dataset and break
 * the comparison of two runs. Not for cryptography.
 */
export function createRandom(seed: number): Random {
  let state = seed | 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int(min, max) {
      if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) {
        throw new RangeError(`Invalid range ${String(min)}..${String(max)}`);
      }
      return min + Math.floor(next() * (max - min + 1));
    },
    pick(items) {
      if (items.length === 0) throw new RangeError('Cannot pick from nothing');
      return items[Math.floor(next() * items.length)];
    },
    chance(probability) {
      return next() < probability;
    },
  };
}
