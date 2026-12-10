import type { SeedOptions } from '../args.js';
import type { SeedData } from '../data.js';
import { buildDemo } from './demo.js';
import { buildEdge } from './edge.js';
import { buildEmpty } from './empty.js';
import { buildMinimal } from './minimal.js';

/**
 * The rows of a profile, in memory: a pure function of the options (D-132).
 * The same profile, `seed`, `today`, `months` and user always give the same
 * rows, ids and timestamps included.
 */
export function buildProfile(options: SeedOptions): SeedData {
  switch (options.profile) {
    case 'empty':
      return buildEmpty(options);
    case 'minimal':
      return buildMinimal(options);
    case 'demo':
      return buildDemo(options);
    case 'edge':
      return buildEdge(options);
  }
}
