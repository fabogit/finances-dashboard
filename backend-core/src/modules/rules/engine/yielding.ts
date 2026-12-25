import { setImmediate } from 'node:timers/promises';

/**
 * How long the core may evaluate rules before it lets other requests run: 50
 * ms of wait go unnoticed, and a pause costs far less than what it interrupts.
 */
export const YIELD_AFTER_MS = 50;

/**
 * A pause for a loop that evaluates rules on many rows. Node runs one piece
 * of JavaScript at a time, so without a pause every other request waits for
 * the whole loop. Call `yielding()` before the loop and await its answer after
 * each row, or give it to `evaluateRulesPausing`: it goes straight on until
 * YIELD_AFTER_MS have passed since the last pause, then lets the pending
 * requests run.
 */
export function yielding(): () => Promise<void> {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < YIELD_AFTER_MS) return;
    await setImmediate();
    since = performance.now();
  };
}
