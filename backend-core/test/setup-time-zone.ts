import { TEST_TIME_ZONE } from './support/time-zone.js';

// Both Vitest configs set TZ before the workers start. If that ever stops
// working (a config that drops it, a runner that ignores it), fail every test
// file: code that reads a calendar date with the local getters would pass
// its tests in UTC (DM-1, testing.md § Time zone).
const actual = Intl.DateTimeFormat().resolvedOptions().timeZone;
if (actual !== TEST_TIME_ZONE) {
  throw new Error(
    `The tests must run in ${TEST_TIME_ZONE}, not ${actual}: see test/support/time-zone.ts`,
  );
}
