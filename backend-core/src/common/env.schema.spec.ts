import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { envSchema, type Env } from './env.schema.js';
import {
  DEFAULT_SCIENCE_RETRY_COUNT,
  DEFAULT_SCIENCE_TIMEOUT_MS,
  MAX_SCIENCE_RETRY_COUNT,
  MAX_SCIENCE_TIMEOUT_MS,
} from '../modules/science/science.constants.js';

/** Parses `config` against the schema; throws a ZodError naming each invalid variable. */
const parse = (config: Record<string, unknown>): Env => envSchema.parse(config);

describe('envSchema', () => {
  const base = { DATABASE_URL: 'postgresql://user:pw@localhost:5432/db' };

  it('should apply the defaults of every optional variable', () => {
    expect(parse(base)).toEqual({
      ...base,
      NODE_ENV: 'development',
      HOST: '0.0.0.0',
      PORT: 3000,
      CORS_ORIGIN: '*',
      SCIENCE_SERVICE_URL: 'http://backend-science:8000',
      SCIENCE_TIMEOUT_MS: DEFAULT_SCIENCE_TIMEOUT_MS,
      SCIENCE_RETRY_COUNT: DEFAULT_SCIENCE_RETRY_COUNT,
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
  ])('should reject %s=%s', (key, value) => {
    expect(() => parse({ ...base, [key]: value })).toThrow(key);
  });

  it('should reject a missing DATABASE_URL', () => {
    expect(() => parse({})).toThrow('DATABASE_URL');
  });

  describe('an empty value counts as unset (D-124)', () => {
    it.each([
      ['NODE_ENV', 'development'],
      ['HOST', '0.0.0.0'],
      ['PORT', 3000],
      ['CORS_ORIGIN', '*'],
      ['SCIENCE_SERVICE_URL', 'http://backend-science:8000'],
      ['SCIENCE_TIMEOUT_MS', DEFAULT_SCIENCE_TIMEOUT_MS],
      ['SCIENCE_RETRY_COUNT', DEFAULT_SCIENCE_RETRY_COUNT],
    ])('should give %s its default', (key, expected) => {
      expect(parse({ ...base, [key]: '' })[key as keyof Env]).toBe(expected);
    });

    it('should keep a text value of only spaces as it is', () => {
      expect(parse({ ...base, HOST: '  ' }).HOST).toBe('  ');
    });

    it('should reject an empty DATABASE_URL as a missing one', () => {
      expect(() => parse({ DATABASE_URL: '' })).toThrow('DATABASE_URL');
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
        'PORT',
        'SCIENCE_RETRY_COUNT',
      ]);
    });
  });
});

describe('envSchema in ConfigModule', () => {
  const databaseUrl = 'postgresql://user:pw@localhost:5432/db';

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
    vi.stubEnv('PORT', '');

    const config = await load();

    expect(config.get('PORT', { infer: true })).toBe(3000);
  });

  it('should give a number its type', async () => {
    vi.stubEnv('DATABASE_URL', databaseUrl);
    vi.stubEnv('SCIENCE_TIMEOUT_MS', '2500');

    const config = await load();

    expect(config.get('SCIENCE_TIMEOUT_MS', { infer: true })).toBe(2500);
  });

  it('should fail at startup with one line per invalid variable', async () => {
    vi.stubEnv('DATABASE_URL', '');
    vi.stubEnv('PORT', '0');
    vi.stubEnv('SCIENCE_RETRY_COUNT', '11');

    const error = await load().catch((e: Error) => e);

    const [first = '', ...rest] = (error as Error).message.split('\n');
    const lines = [first.replace('Config validation error: ', ''), ...rest];
    expect(lines.map((line) => line.split(':')[0]).toSorted()).toEqual([
      'DATABASE_URL',
      'PORT',
      'SCIENCE_RETRY_COUNT',
    ]);
  });
});
