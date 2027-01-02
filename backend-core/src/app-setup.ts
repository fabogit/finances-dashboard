import {
  ClassSerializerInterceptor,
  ForbiddenException,
  INestApplication,
  NestApplicationOptions,
  StandardSchemaSerializerInterceptor,
  StandardSchemaValidationPipe,
  Type,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { HttpAdapterHost, NestFactory, Reflector } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { NestNodeApplication, NodeAdapter } from '@nestjs/platform-node';
import {
  DocumentBuilder,
  type OpenAPIObject,
  SwaggerModule,
} from '@nestjs/swagger';
import helmet from 'helmet';
import { RequestErrorCode } from './common/api-error-codes.js';
import { forbidden } from './common/api-exceptions.js';
import { isAllowedHost } from './common/allowed-hosts.js';
import { Env } from './common/env.schema.js';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';
import { RetryAfterInterceptor } from './common/resource-busy.js';
import {
  formatUploadLimit,
  UPLOAD_LIMIT_PLACEHOLDER,
} from './common/upload/upload-limit.js';
import { writeImportLimits } from './modules/imports/preview/import-limits.js';

/**
 * The options every HTTP application of the core is created with, by `main.ts`
 * and by the tests. The parsers of the adapter are off because it adds the one
 * for HTML forms together with the one for JSON: `configureApp` adds JSON
 * alone (D-156).
 */
export const HTTP_APP_OPTIONS = {
  bodyParser: false,
} satisfies NestApplicationOptions;

/**
 * Creates the HTTP application of a module, on the native Node adapter instead
 * of Express (ADR-0011). `configureApp` completes it.
 */
export function createHttpApp(
  module: Type,
  options?: NestApplicationOptions,
): Promise<NestNodeApplication> {
  return NestFactory.create<NestNodeApplication>(module, new NodeAdapter(), {
    ...options,
    ...HTTP_APP_OPTIONS,
  });
}

/**
 * What the HTTP application needs besides its modules: security headers, the
 * refusal of other sites and unknown hosts, CORS, the JSON parser, the two
 * validation systems, the error filter and the `/api/v1` prefix. The end-to-end
 * tests call it too, so that they run on what `main.ts` starts.
 *
 * The middleware runs in the order written here, before the routes, Swagger
 * and the static files.
 */
export function configureApp(app: NestNodeApplication): void {
  const configService = app.get<ConfigService<Env, true>>(ConfigService);

  // Security enhancements
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https:'],
          imgSrc: ["'self'", 'data:', 'https:'],
        },
      },
    }),
  );

  // Refuses a write that the page of another site sends (D-156), before
  // anything reads its body. `*` names no origin to trust: it lets every page
  // write, as it lets every page read.
  const corsOrigin = configService.get('CORS_ORIGIN', { infer: true });
  if (corsOrigin !== '*') {
    app.enableCsrfProtection({
      trustedOrigins: corsOrigin ? [corsOrigin] : [],
    });
    // Nest refuses with the code of every 403, `Forbidden`: this gives it one
    // of its own. It sees only the errors of what is registered above it, and
    // has to stay right here. A route's own 403 never comes this way.
    app.use(
      (
        error: unknown,
        _req: IncomingMessage,
        _res: ServerResponse,
        next: (error: unknown) => void,
      ) => {
        next(
          error instanceof ForbiddenException
            ? forbidden(error.message, RequestErrorCode.CROSS_SITE_REQUEST)
            : error,
        );
      },
    );
  }

  // Refuses a host that is neither this machine nor in ALLOWED_HOSTS (D-156),
  // before CORS answers a preflight. The header itself, never
  // X-Forwarded-Host, which anyone can write.
  const allowedHosts = configService.get('ALLOWED_HOSTS', { infer: true });
  app.use(
    (
      req: IncomingMessage,
      _res: ServerResponse,
      next: (error?: unknown) => void,
    ) => {
      next(
        isAllowedHost(req.headers.host, allowedHosts)
          ? undefined
          : forbidden(
              'This host is not allowed: ALLOWED_HOSTS names the others the core answers',
              RequestErrorCode.HOST_NOT_ALLOWED,
            ),
      );
    },
  );

  app.enableCors({
    // `false` sends no CORS header, so the browser allows no other origin.
    origin: corsOrigin ?? false,
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE',
    preflightContinue: false,
    optionsSuccessStatus: 204,
  });

  // JSON only, with the limits of the adapter (ADR-0011): a form is what a
  // page of another site can send without asking, and only the routes with
  // @FileUpload() read one.
  app.useBodyParser('json');

  // Two validation systems side by side (ADR-0010): a route that declares a
  // Standard Schema (`@Body({ schema })`, `@Query({ schema })`, `@Param(name,
  // { schema })`) is checked by StandardSchemaValidationPipe, which leaves
  // other parameters alone; a parameter typed with a class-validator DTO is
  // checked by ValidationPipe, which skips the plain types of `z.infer`. The
  // class-validator pipe and interceptor go when #96 rebuilds the science
  // client, the last user of those DTOs.
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
    }),
    new StandardSchemaValidationPipe(),
  );

  // Responses: `@SerializeOptions({ schema })` drops the fields its schema
  // does not list and answers 500 to a value that breaks it (a server bug).
  // A 503 for a busy resource gets its `Retry-After` header (D-140).
  const reflector = app.get(Reflector);
  app.useGlobalInterceptors(
    new ClassSerializerInterceptor(reflector),
    new StandardSchemaSerializerInterceptor(reflector),
    new RetryAfterInterceptor(),
  );

  const httpAdapter = app.get(HttpAdapterHost);
  app.useGlobalFilters(new AllExceptionsFilter(httpAdapter));

  app.setGlobalPrefix('api');

  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: '1',
  });
}

/**
 * Path of the Swagger UI; the OpenAPI document is served at `/docs-json`.
 * Outside the `api` prefix, next to the static landing page.
 */
export const SWAGGER_PATH = 'docs';

/**
 * The introduction of the OpenAPI document, in Markdown: what holds on every
 * route, so that no route repeats it.
 */
const API_DESCRIPTION = `API for managing and analyzing personal expenses.

- **Amounts** are integers in cents: 1234 is 12.34 €.
- **Dates** are calendar dates, \`YYYY-MM-DD\`.
- **Updates:** a field left out stays as it is; \`null\` clears it, where \`null\` is allowed.
- **Errors:** every error has the body \`ApiError\`, whose \`error\` is the code to test. Besides the errors listed on a route, any route can answer \`500\` and \`403 HOST_NOT_ALLOWED\` (the core reached by a name it does not know); one that is not a \`GET\` \`403 CROSS_SITE_REQUEST\` (sent by the page of another site); and a route with a body \`413\` (too large) or \`415\` (an encoding or charset that is not supported).
- **Ids in the texts:** those such as D-73 are decisions, in \`documents/decisions.md\`; those such as CAT-3 are examples, in \`documents/flows/\`.`;

/** Serves the Swagger UI and the OpenAPI document of the API. */
function setupSwagger(app: INestApplication): void {
  // The same relative path from src/ (tests) and from dist/ (build).
  const { version } = JSON.parse(
    readFileSync(join(import.meta.dirname, '../package.json'), 'utf8'),
  ) as { version: string };

  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('Finance Dashboard API')
      .setDescription(API_DESCRIPTION)
      .setVersion(version)
      .build(),
  );
  // The decorator of an upload does not know the limit, nor those of an import,
  // which follow it: they are written here, in the document of this application.
  const maxBytes = app
    .get<ConfigService<Env, true>>(ConfigService)
    .get('UPLOAD_MAX_BYTES', { infer: true });
  SwaggerModule.setup(
    SWAGGER_PATH,
    app,
    JSON.parse(
      writeImportLimits(JSON.stringify(document), maxBytes).replaceAll(
        UPLOAD_LIMIT_PLACEHOLDER,
        formatUploadLimit(maxBytes),
      ),
    ) as OpenAPIObject,
  );
}

/**
 * Everything `main.ts` sets on the application before it listens. Swagger comes
 * second: registered first, it would answer before the checks of
 * `configureApp` (D-156).
 */
export function setupApp(app: NestNodeApplication): void {
  configureApp(app);
  setupSwagger(app);
}
