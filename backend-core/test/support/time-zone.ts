/**
 * The time zone both test suites run in.
 *
 * A `DATE` column reaches JavaScript as a `Date` at midnight UTC, so code that
 * reads it with the local getters (`getDate()`, `getMonth()`) is wrong only off
 * UTC: on a machine in UTC every calendar-date test passes whatever the code
 * does (roadmap § Open risks, DM-1). New York is behind UTC, so a date read with
 * the local getters falls on the previous day and the test fails.
 */
export const TEST_TIME_ZONE = 'America/New_York';
