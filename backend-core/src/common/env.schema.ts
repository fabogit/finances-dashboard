import { z } from 'zod';
import {
  DEFAULT_SCIENCE_RETRY_COUNT,
  DEFAULT_SCIENCE_TIMEOUT_MS,
  MAX_SCIENCE_RETRY_COUNT,
  MAX_SCIENCE_TIMEOUT_MS,
} from '../modules/science/science.constants.js';
import { isHostName } from './allowed-hosts.js';

/** The environments `NODE_ENV` can name. */
export const NodeEnv = {
  DEVELOPMENT: 'development',
  PRODUCTION: 'production',
  TEST: 'test',
} as const;

/**
 * Drops the variables set to an empty string, so that an empty variable
 * (`PORT=`) is read as an unset one and takes its default, or is reported as
 * missing when it has none (D-124). One rule for every variable, applied to the
 * whole object: a variable added later needs nothing to follow it, and
 * `z.coerce.number()` never sees the `""` it would turn into `0`.
 */
const emptyIsUnset = (config: unknown): unknown =>
  typeof config === 'object' && config !== null
    ? Object.fromEntries(
        Object.entries(config).filter(([, value]) => value !== ''),
      )
    : config;

/** `*`, or the origin of a page exactly as a browser writes it in `Origin`. */
const isAnyOrOrigin = (value: string): boolean =>
  value === '*' ||
  (/^https?:/.test(value) &&
    !value.includes('*') &&
    URL.canParse(value) &&
    new URL(value).origin === value);

/**
 * The environment of the core, passed to `ConfigModule.forRoot({ validationSchema })`.
 * The only place where the defaults of the variables are written, except the ones
 * of the science client, which live in `science.constants.ts` with their reasons.
 * Variables not declared here are not part of the validated result, which the
 * code reads through `ConfigService<Env, true>`.
 */
export const envSchema = z.preprocess(
  emptyIsUnset,
  z.object({
    NODE_ENV: z.enum(NodeEnv).default(NodeEnv.DEVELOPMENT),
    HOST: z.string().default('0.0.0.0'),
    /** A TCP port: 0 would pick a random one, above 65535 does not exist. */
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    /**
     * The one other origin whose pages may read the API and write to it in a
     * browser, such as the client's in development; `*` allows every page.
     * Unset, none: the API has no login yet, so any page open in the browser
     * could read and change the data (D-148, D-156). A client served by the
     * core shares its origin and needs none.
     */
    CORS_ORIGIN: z
      .string()
      .refine(isAnyOrOrigin, {
        error:
          'expected * or one origin, http(s)://host[:port], with no path and no final slash',
      })
      .optional(),
    /**
     * The names, besides this machine's, a request may reach the core by,
     * separated by commas (`core.lan,192.168.1.10`): any other `Host` is
     * refused (D-156). Unset, none.
     */
    ALLOWED_HOSTS: z
      .string()
      .transform((value, ctx) => {
        const names = value.split(',').map((name) => name.trim().toLowerCase());
        const wrong = names.flatMap((name, i) =>
          isHostName(name) ? [] : [i + 1],
        );
        if (wrong.length > 0) {
          // By position: Nest hides the value of a variable in this error.
          ctx.addIssue({
            code: 'custom',
            message: `expected host names separated by commas, with no scheme, port or wildcard; wrong: ${wrong.join(', ')}`,
          });
        }
        return names;
      })
      .default([]),
    DATABASE_URL: z.string(),
    /**
     * The user every request runs as until authentication exists (D-48, #62,
     * #63): the request context reads it, and the Prisma extension scopes
     * every query to it. A UUID, like `User.id`. No default: a core started
     * without it stops, instead of running as a user nobody chose. The seed
     * creates this user; if it does not exist, the core starts with a warning.
     */
    FIXED_USER_ID: z.uuid(),
    /** The service name in Docker Compose; `http://localhost:8000` when running locally. */
    SCIENCE_SERVICE_URL: z.string().default('http://backend-science:8000'),
    SCIENCE_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_SCIENCE_TIMEOUT_MS)
      .default(DEFAULT_SCIENCE_TIMEOUT_MS),
    SCIENCE_RETRY_COUNT: z.coerce
      .number()
      .int()
      .min(0)
      .max(MAX_SCIENCE_RETRY_COUNT)
      .default(DEFAULT_SCIENCE_RETRY_COUNT),
    /**
     * The largest file an upload may bring, in bytes (#142): 5 MiB, the limit
     * since D-122. At most 50 MiB, because the file is held in memory. At least
     * 1 MiB, because the rows and the texts of an import follow it (#191):
     * 300 rows for each MiB.
     */
    UPLOAD_MAX_BYTES: z.coerce
      .number()
      .int()
      .min(2 ** 20)
      .max(50 * 2 ** 20)
      .default(5 * 2 ** 20),
  }),
);

export type Env = z.infer<typeof envSchema>;
