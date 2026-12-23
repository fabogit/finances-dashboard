import { parseArgs, SeedArgsError } from './args.js';
import { testId } from '../../test/support/ids.js';

const USER = testId('user');
const env = { FIXED_USER_ID: USER };
// 23:30 UTC on 3 December: already 4 December in Rome, where the user lives
const now = new Date(Date.UTC(2026, 11, 3, 23, 30));

describe('parseArgs', () => {
  it('takes the profile and the defaults, with today in the time zone of the user', () => {
    expect(parseArgs(['demo'], env, now)).toEqual({
      profile: 'demo',
      seed: 1,
      months: 12,
      today: new Date(Date.UTC(2026, 11, 4)),
      userId: USER,
    });
  });

  it('takes --months, --seed and --today', () => {
    const options = parseArgs(
      ['edge', '--months', '6', '--seed', '42', '--today', '2026-12-03'],
      env,
      now,
    );
    expect(options).toMatchObject({
      profile: 'edge',
      months: 6,
      seed: 42,
      today: new Date(Date.UTC(2026, 11, 3)),
    });
  });

  it.each([
    [[], env, /profile/],
    [['nope'], env, /profile/],
    [['demo', 'edge'], env, /profile/],
    [['demo', '--months', '0'], env, /months/],
    [['demo', '--months', '61'], env, /months/],
    [['demo', '--months', '1.5'], env, /months/],
    [['demo', '--months', 'x'], env, /months/],
    [['demo', '--seed', '-1'], env, /seed/],
    [['demo', '--seed', 'abc'], env, /seed/],
    [['demo', '--today', '2026-02-30'], env, /today/],
    [['demo', '--today', '03/12/2026'], env, /today/],
    [['demo', '--colour', 'red'], env, /colour/],
    [['demo'], {}, /FIXED_USER_ID/],
    [['demo'], { FIXED_USER_ID: '' }, /FIXED_USER_ID/],
    [['demo'], { FIXED_USER_ID: 'not-a-uuid' }, /FIXED_USER_ID/],
  ])('rejects %j with a message that names the problem', (argv, e, message) => {
    expect(() => parseArgs(argv, e, now)).toThrow(SeedArgsError);
    expect(() => parseArgs(argv, e, now)).toThrow(message);
  });

  it('reports every problem at once, one per line', () => {
    try {
      parseArgs(['demo', '--months', '0', '--seed', 'x'], {}, now);
      expect.unreachable();
    } catch (error) {
      const lines = (error as Error).message.split('\n');
      expect(lines).toHaveLength(3);
    }
  });
});
