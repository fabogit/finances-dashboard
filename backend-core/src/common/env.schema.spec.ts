import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { envSchema, type Env } from './env.schema.js';
import {
  DEFAULT_SCIENCE_RETRY_COUNT,
  DEFAULT_SCIENCE_TIMEOUT_MS,
  MAX_SCIENCE_RETRY_COUNT,
  MAX_SCIENCE_TIMEOUT_MS,
} from '../modules/science/science.constants.js';
import { testId } from '../../test/support/ids.js';

/** Parses `config` against the schema; throws a ZodError naming each invalid variable. */
const parse = (config: Record<string, unknown>): Env => envSchema.parse(config);

describe('envSchema', () => {
  const base = {
    DATABASE_URL: 'postgresql://user:pw@localhost:5432/db',
    FIXED_USER_ID: testId('user'),
  };

  it('should apply the defaults of every optional variable', () => {
    expect(parse(base)).toEqual({
      ...base,
      NODE_ENV: 'development',
      HOST: '0.0.0.0',
      PORT: 3000,
      ALLOWED_HOSTS: [],
      SCIENCE_SERVICE_URL: 'http://backend-science:8000',
      SCIENCE_TIMEOUT_MS: DEFAULT_SCIENCE_TIMEOUT_MS,
      SCIENCE_RETRY_COUNT: DEFAULT_SCIENCE_RETRY_COUNT,
      UPLOAD_MAX_BYTES: 5 * 2 ** 20,
    });
  });

  // No default: an API without a login answers no other origin until one is named.
  it('should allow no other origin unless CORS_ORIGIN names one', () => {
    expect(parse(base).CORS_ORIGIN).toBeUndefined();
    expect(
      parse({ ...base, CORS_ORIGIN: 'http://localhost:4200' }).CORS_ORIGIN,
    ).toBe('http://localhost:4200');
  });

  // Compared with the Origin header as the browser writes it: a value it never
  // sends would refuse every page without a word (D-156).
  it.each(['*', 'https://app.example', 'http://[::1]:4200'])(
    'should accept CORS_ORIGIN=%s',
    (value) => {
      expect(parse({ ...base, CORS_ORIGIN: value }).CORS_ORIGIN).toBe(value);
    },
  );

  it.each([
    'http://localhost:4200/',
    'http://localhost:4200/app',
    'localhost:4200',
    'HTTP://localhost:4200',
    'https://app.example:443',
    'https://*.example',
    'http://a.example,http://b.example',
    'ws://localhost:4200',
    'null',
    ' ',
  ])('should reject CORS_ORIGIN=%s', (value) => {
    expect(() => parse({ ...base, CORS_ORIGIN: value })).toThrow('CORS_ORIGIN');
  });

  it('should read ALLOWED_HOSTS as a list of names in lower case', () => {
    expect(
      parse({ ...base, ALLOWED_HOSTS: 'Core.lan, 192.168.1.10,[fd00::1]' })
        .ALLOWED_HOSTS,
    ).toEqual(['core.lan', '192.168.1.10', '[fd00::1]']);
  });

  it.each([
    '*',
    '*.lan',
    'core.lan:3000',
    'http://core.lan',
    'core.lan/',
    'me@core.lan',
    'fd00::1',
    '192.168.1',
    'core.lan,',
    'core.lan nas.lan',
    ' ',
  ])('should reject ALLOWED_HOSTS=%s', (value) => {
    expect(() => parse({ ...base, ALLOWED_HOSTS: value })).toThrow(
      'ALLOWED_HOSTS',
    );
  });

  // By position: Nest hides the value of a variable in the error at startup.
  it('should say which entries of ALLOWED_HOSTS are wrong, in one line', () => {
    const result = envSchema.safeParse({
      ...base,
      ALLOWED_HOSTS: 'core.lan,*,nas.lan:80',
    });

    expect(result.error?.issues).toHaveLength(1);
    expect(result.error?.issues[0]).toMatchObject({
      path: ['ALLOWED_HOSTS'],
      message: expect.stringMatching(/wrong: 2, 3$/) as string,
    });
  });

  it('should convert numbers read as strings to numbers', () => {
    const config = parse({
      ...base,
      PORT: '8080',
      SCIENCE_TIMEOUT_MS: '2500',
      SCIENCE_RETRY_COUNT: '0',
    });

    expect(config.PORT).toBe(8080);
    expect(config.SCIENCE_TIMEOUT_MS).toBe(2500);
    expect(config.SCIENCE_RETRY_COUNT).toBe(0);
  });

  it('should accept the largest science client values', () => {
    const config = parse({
      ...base,
      SCIENCE_TIMEOUT_MS: String(MAX_SCIENCE_TIMEOUT_MS),
      SCIENCE_RETRY_COUNT: String(MAX_SCIENCE_RETRY_COUNT),
    });

    expect(config.SCIENCE_TIMEOUT_MS).toBe(2_147_483_647);
    expect(config.SCIENCE_RETRY_COUNT).toBe(10);
  });

  it('should accept the ends of the PORT range', () => {
    expect(parse({ ...base, PORT: '1' }).PORT).toBe(1);
    expect(parse({ ...base, PORT: '65535' }).PORT).toBe(65535);
  });

  // The file is held in memory: 50 MiB is the most one upload may take (#142).
  // With less than 1 MiB an import would have no rows (#191).
  it('should accept the ends of the UPLOAD_MAX_BYTES range', () => {
    expect(
      parse({ ...base, UPLOAD_MAX_BYTES: String(2 ** 20) }).UPLOAD_MAX_BYTES,
    ).toBe(2 ** 20);
    expect(
      parse({ ...base, UPLOAD_MAX_BYTES: String(50 * 2 ** 20) })
        .UPLOAD_MAX_BYTES,
    ).toBe(50 * 2 ** 20);
  });

  it('should keep the variables the schema does not declare out of the result', () => {
    expect(parse({ ...base, PATH: '/usr/bin' })).not.toHaveProperty('PATH');
  });

  it.each([
    ['PORT', '0'],
    ['PORT', '65536'],
    ['PORT', '70000'],
    ['PORT', '-1'],
    ['PORT', '80.5'],
    ['PORT', 'http'],
    ['PORT', ' '],
    ['NODE_ENV', 'staging'],
    ['SCIENCE_TIMEOUT_MS', '0'],
    ['SCIENCE_TIMEOUT_MS', 'soon'],
    ['SCIENCE_TIMEOUT_MS', '2147483648'],
    ['SCIENCE_RETRY_COUNT', '-1'],
    ['SCIENCE_RETRY_COUNT', '1.5'],
    ['SCIENCE_RETRY_COUNT', '11'],
    ['UPLOAD_MAX_BYTES', '0'],
    ['UPLOAD_MAX_BYTES', '-1'],
    ['UPLOAD_MAX_BYTES', String(50 * 2 ** 20 + 1)],
    ['UPLOAD_MAX_BYTES', String(2 ** 20 - 1)],
    ['UPLOAD_MAX_BYTES', `${2 ** 20}.5`],
    ['UPLOAD_MAX_BYTES', '5MB'],
    ['UPLOAD_MAX_BYTES', ' '],
    ['FIXED_USER_ID', 'demo_user'],
    ['FIXED_USER_ID', testId('user').slice(0, 23)],
    ['FIXED_USER_ID', ' '],
  ])('should reject %s=%s', (key, value) => {
    expect(() => parse({ ...base, [key]: value })).toThrow(key);
  });

  it('should reject a missing DATABASE_URL', () => {
    expect(() => parse({ FIXED_USER_ID: base.FIXED_USER_ID })).toThrow(
      'DATABASE_URL',
    );
  });

  // Requests run as this user until authentication exists (D-48); it has no
  // default, so a core started without it stops instead of running as nobody.
  it('should reject a missing FIXED_USER_ID', () => {
    expect(() => parse({ DATABASE_URL: base.DATABASE_URL })).toThrow(
      'FIXED_USER_ID',
    );
  });

  describe('an empty value counts as unset (D-124)', () => {
    it.each([
      ['NODE_ENV', 'development'],
      ['HOST', '0.0.0.0'],
      ['PORT', 3000],
      ['CORS_ORIGIN', undefined],
      ['SCIENCE_SERVICE_URL', 'http://backend-science:8000'],
      ['SCIENCE_TIMEOUT_MS', DEFAULT_SCIENCE_TIMEOUT_MS],
      ['SCIENCE_RETRY_COUNT', DEFAULT_SCIENCE_RETRY_COUNT],
      ['UPLOAD_MAX_BYTES', 5 * 2 ** 20],
    ])('should give %s its default', (key, expected) => {
      expect(parse({ ...base, [key]: '' })[key as keyof Env]).toBe(expected);
    });

    it('should give ALLOWED_HOSTS no name', () => {
      expect(parse({ ...base, ALLOWED_HOSTS: '' }).ALLOWED_HOSTS).toEqual([]);
    });

    it('should keep a text value of only spaces as it is', () => {
      expect(parse({ ...base, HOST: '  ' }).HOST).toBe('  ');
    });

    it('should reject an empty DATABASE_URL as a missing one', () => {
      expect(() => parse({ ...base, DATABASE_URL: '' })).toThrow(
        'DATABASE_URL',
      );
    });

    it('should reject an empty FIXED_USER_ID as a missing one', () => {
      expect(() => parse({ ...base, FIXED_USER_ID: '' })).toThrow(
        'FIXED_USER_ID',
      );
    });
  });

  describe('the error', () => {
    it('should name each invalid variable', () => {
      const result = envSchema.safeParse({
        PORT: '0',
        SCIENCE_RETRY_COUNT: '11',
      });

      const paths = result.error?.issues.map((issue) => issue.path.join('.'));
      expect(paths?.toSorted()).toEqual([
        'DATABASE_URL',
        'FIXED_USER_ID',
        'PORT',
        'SCIENCE_RETRY_COUNT',
      ]);
    });
  });
});

describe('envSchema in ConfigModule', () => {
  const databaseUrl = 'postgresql://user:pw@localhost:5432/db';
  const fixedUserId = testId('user');

  const load = async () => {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          ignoreEnvFile: true,
          validationSchema: envSchema,
        }),
      ],
    }).compile();
    return module.get<ConfigService<Env, true>>(ConfigService);
  };

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('should give the default to an empty variable', async () => {
    vi.stubEnv('DATABASE_URL', databaseUrl);
    vi.stubEnv('FIXED_USER_ID', fixedUserId);
    vi.stubEnv('PORT', '');

    const config = await load();

    expect(config.get('PORT', { infer: true })).toBe(3000);
  });

  it('should give FIXED_USER_ID as it is set', async () => {
    vi.stubEnv('DATABASE_URL', databaseUrl);
    vi.stubEnv('FIXED_USER_ID', fixedUserId);

    const config = await load();

    expect(config.get('FIXED_USER_ID', { infer: true })).toBe(fixedUserId);
  });

  it('should give a number its type', async () => {
    vi.stubEnv('DATABASE_URL', databaseUrl);
    vi.stubEnv('FIXED_USER_ID', fixedUserId);
    vi.stubEnv('SCIENCE_TIMEOUT_MS', '2500');

    const config = await load();

    expect(config.get('SCIENCE_TIMEOUT_MS', { infer: true })).toBe(2500);
  });

  it('should give ALLOWED_HOSTS as a list, set or not', async () => {
    vi.stubEnv('DATABASE_URL', databaseUrl);
    vi.stubEnv('FIXED_USER_ID', fixedUserId);

    expect((await load()).get('ALLOWED_HOSTS', { infer: true })).toEqual([]);

    vi.stubEnv('ALLOWED_HOSTS', 'core.lan,nas.lan');

    expect((await load()).get('ALLOWED_HOSTS', { infer: true })).toEqual([
      'core.lan',
      'nas.lan',
    ]);
  });

  it('should fail at startup with one line per invalid variable', async () => {
    vi.stubEnv('DATABASE_URL', '');
    vi.stubEnv('FIXED_USER_ID', 'demo_user');
    vi.stubEnv('PORT', '0');
    vi.stubEnv('SCIENCE_RETRY_COUNT', '11');
    vi.stubEnv('UPLOAD_MAX_BYTES', '0');

    const error = await load().catch((e: Error) => e);

    const [first = '', ...rest] = (error as Error).message.split('\n');
    const lines = [first.replace('Config validation error: ', ''), ...rest];
    expect(lines.map((line) => line.split(':')[0]).toSorted()).toEqual([
      'DATABASE_URL',
      'FIXED_USER_ID',
      'PORT',
      'SCIENCE_RETRY_COUNT',
      'UPLOAD_MAX_BYTES',
    ]);
  });
});
