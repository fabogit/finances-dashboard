import {
  ClassSerializerInterceptor,
  INestApplication,
  StandardSchemaSerializerInterceptor,
  StandardSchemaValidationPipe,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpAdapterHost, Reflector } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { Env } from './common/env.schema.js';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';
import { RetryAfterInterceptor } from './common/resource-busy.js';

export function configureApp(app: INestApplication): void {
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

  app.enableCors({
    // `false` sends no CORS header, so the browser allows no other origin.
    origin: configService.get('CORS_ORIGIN', { infer: true }) ?? false,
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE',
    preflightContinue: false,
    optionsSuccessStatus: 204,
  });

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

/** Serves the Swagger UI and the OpenAPI document of the API. */
export function setupSwagger(app: INestApplication): void {
  // The same relative path from src/ (tests) and from dist/ (build).
  const { version } = JSON.parse(
    readFileSync(join(import.meta.dirname, '../package.json'), 'utf8'),
  ) as { version: string };

  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('Finance Dashboard API')
      .setDescription('API for managing and analyzing personal expenses')
      .setVersion(version)
      .build(),
  );
  SwaggerModule.setup(SWAGGER_PATH, app, document);
}
