import { TEST_TIME_ZONE } from './support/time-zone.js';

// Both Vitest configs set TZ before the workers start. If that ever stops
// working (a config that drops it, a runner that ignores it), fail every test
// file instead of letting the calendar-date tests pass in UTC (DM-1).
const actual = Intl.DateTimeFormat().resolvedOptions().timeZone;
if (actual !== TEST_TIME_ZONE) {
  throw new Error(
    `The tests must run in ${TEST_TIME_ZONE}, not ${actual}: see test/support/time-zone.ts`,
  );
}
