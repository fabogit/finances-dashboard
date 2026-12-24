import { Type } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TestingModule } from '@nestjs/testing';
import { NestNodeApplication, NodeAdapter } from '@nestjs/platform-node';
import {
  configureApp,
  createHttpApp,
  HTTP_APP_OPTIONS,
  setupApp,
} from '../src/app-setup.js';
import { Env } from '../src/common/env.schema.js';
import { TestAppModule } from './support/test-app.module.js';

/**
 * Builds the application of an end-to-end test on the same HTTP adapter and
 * options as `main.ts` (ADR-0011): without an adapter,
 * `createNestApplication()` builds an Express application. Applies the shared
 * configuration and initialises it.
 */
export async function createApp(
  moduleFixture: TestingModule,
): Promise<NestNodeApplication> {
  const app = moduleFixture.createNestApplication<NestNodeApplication>(
    new NodeAdapter(),
    HTTP_APP_OPTIONS,
  );
  configureApp(app);
  await app.init();
  return app;
}

/**
 * Builds the whole application as `main.ts` does, static files and Swagger UI
 * included: a TestingModule instantiates ServeStaticModule before the HTTP
 * adapter exists, so it would serve nothing. `config` replaces variables of
 * the environment. The module adds the test-only routes to the application's,
 * unless another one is given.
 */
export async function createFullApp(
  config: Partial<Env> = {},
  module: Type = TestAppModule,
): Promise<NestNodeApplication> {
  const app = await createHttpApp(module, {
    logger: false,
    // A startup error fails the test with its stack, instead of aborting
    // the Vitest worker (Nest's default) with no message.
    abortOnError: false,
  });
  const configService = app.get(ConfigService);
  for (const [name, value] of Object.entries(config)) {
    configService.set(name, value);
  }
  setupApp(app);
  await app.init();
  return app;
}
