import { FixedClock, SystemClock } from './clock.js';

describe('Clock', () => {
  it('SystemClock reads the system time', () => {
    const before = Date.now();
    const now = new SystemClock().now().getTime();
    expect(now).toBeGreaterThanOrEqual(before);
    expect(now).toBeLessThanOrEqual(Date.now());
  });

  it('FixedClock always answers the instant it was given', () => {
    const clock = new FixedClock(new Date('2026-11-09T12:00:00.000Z'));
    expect(clock.now().toISOString()).toBe('2026-11-09T12:00:00.000Z');
    expect(clock.now().toISOString()).toBe('2026-11-09T12:00:00.000Z');
  });

  it('FixedClock can be moved, for a test that needs a later today', () => {
    const clock = new FixedClock(new Date('2026-11-09T12:00:00.000Z'));
    clock.set(new Date('2026-11-10T12:00:00.000Z'));
    expect(clock.now().toISOString()).toBe('2026-11-10T12:00:00.000Z');
  });

  it('FixedClock hands out a copy, so a caller cannot move it', () => {
    const clock = new FixedClock(new Date('2026-11-09T12:00:00.000Z'));
    clock.now().setUTCFullYear(2000);
    expect(clock.now().toISOString()).toBe('2026-11-09T12:00:00.000Z');
  });
});
