import { INestApplication } from '@nestjs/common';
import { CLASS_SERIALIZER_OPTIONS } from '@nestjs/common/serializer/class-serializer.constants.js';
import { ModulesContainer, NestFactory } from '@nestjs/core';
import { NodeAdapter } from '@nestjs/platform-node';
import { DECORATORS } from '@nestjs/swagger';
import { Server } from 'http';
import request from 'supertest';
import { z } from 'zod';
import { AppModule } from '../src/app.module.js';
import { configureApp, setupSwagger } from '../src/app-setup.js';

interface Schema {
  $ref?: string;
  allOf?: Schema[];
  type?: string;
  description?: string;
  example?: unknown;
  nullable?: boolean;
  minimum?: number;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
}

interface Operation {
  operationId: string;
  summary?: string;
  parameters: { name: string; description?: string }[];
  responses: Record<
    string,
    { content?: Record<string, { schema?: Schema } | undefined> }
  >;
}

interface Document {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
}

/** The names that say it all: these, and a required id that is never null. */
const PLAIN = /^(id|name|createdAt|updatedAt)$/;
const PLAIN_ID = /Id$/;

/** The body of every error (`apiErrorSchema`). */
const API_ERROR = '#/components/schemas/ApiError';

/** The mistakes of a schema, and of the ones inside it, each with its path. */
function schemaProblems(path: string, schema: Schema): string[] {
  const problems: string[] = [];
  if (
    schema.example !== undefined &&
    !z
      .fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0], {
        defaultTarget: 'openapi-3.0',
      })
      .safeParse(schema.example).success
  ) {
    problems.push(`${path}: the example does not fit the schema`);
  }
  for (const [name, field] of Object.entries(schema.properties ?? {})) {
    const at = `${path}.${name}`;
    const always = schema.required?.includes(name) && !field.nullable;
    // A component, or a list of objects, is described by its own fields.
    const nested = field.$ref ?? field.allOf ?? field.items?.$ref;
    const plain =
      PLAIN.test(name) ||
      (always && (PLAIN_ID.test(name) || nested || field.items?.properties));
    if (!field.description && !plain) problems.push(`${at}: no description`);
    // Only amounts go below 0: a count starts at 0, a limit at 1.
    if ((field.minimum ?? 0) < 0 && !/\bcents\b/i.test(field.description ?? ''))
      problems.push(`${at}: an amount that does not say it is in cents`);
    problems.push(...schemaProblems(at, field));
  }
  if (schema.items) {
    problems.push(...schemaProblems(`${path}[]`, schema.items));
  }
  return problems;
}

/** The mistakes of a route: the document, and the handler behind it. */
function operationProblems(
  route: string,
  operation: Operation,
  handler: object | undefined,
): string[] {
  const problems: string[] = [];
  if (!operation.summary) problems.push(`${route}: no summary`);
  for (const { name, description } of operation.parameters) {
    if (!description) problems.push(`${route}: no description of ${name}`);
  }
  for (const [status, { content }] of Object.entries(operation.responses)) {
    const schema = content?.['application/json']?.schema;
    if (status !== '204' && !schema) {
      problems.push(`${route}: no schema for ${status}`);
    } else if (/^[45]/.test(status) && schema?.$ref !== API_ERROR) {
      problems.push(`${route}: the schema for ${status} is not ApiError`);
    }
  }
  // The same schema object cuts the response and documents it.
  if (!handler) return [...problems, `${route}: no handler`];
  const serialized = (
    Reflect.getMetadata(CLASS_SERIALIZER_OPTIONS, handler) as
      | { schema?: unknown }
      | undefined
  )?.schema;
  const documented = Object.entries(
    (Reflect.getMetadata(DECORATORS.API_RESPONSE, handler) ?? {}) as Record<
      string,
      { standardSchema?: unknown }
    >,
  ).find(([status]) => status.startsWith('2'))?.[1].standardSchema;
  if (serialized !== documented) {
    problems.push(`${route}: @SerializeOptions and @ApiResponse differ`);
  }
  return problems;
}

/** The handlers of the application, by the operationId Swagger gives them. */
function handlersOf(app: INestApplication): Map<string, object> {
  const handlers = new Map<string, object>();
  for (const module of app.get(ModulesContainer).values()) {
    for (const { metatype } of module.controllers.values()) {
      if (!metatype) continue;
      const methods = Object.entries(
        Object.getOwnPropertyDescriptors(metatype.prototype),
      );
      for (const [name, { value }] of methods) {
        handlers.set(`${metatype.name}_${name}_v1`, value as object);
      }
    }
  }
  return handlers;
}

// The document of the application itself, with no test route: what a person
// reads at /docs. No database is needed.
describe('OpenAPI document (E2E)', () => {
  let app: INestApplication;
  let document: Document;

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, new NodeAdapter(), {
      logger: false,
      abortOnError: false,
    });
    configureApp(app);
    setupSwagger(app);
    await app.init();
    const res = await request(app.getHttpServer() as Server).get('/docs-json');
    document = res.body as Document;
  });

  afterAll(async () => {
    await app.close();
  });

  it('documents every route, with the schema its response is cut to', () => {
    const handlers = handlersOf(app);
    const routes = Object.entries(document.paths).flatMap(([path, methods]) =>
      Object.entries(methods).map(
        ([method, operation]) =>
          [`${method.toUpperCase()} ${path}`, operation] as const,
      ),
    );

    expect(routes.length).toBeGreaterThan(0);
    expect(
      routes.flatMap(([route, operation]) =>
        operationProblems(
          route,
          operation,
          handlers.get(operation.operationId),
        ),
      ),
    ).toEqual([]);
  });

  it('describes every field, with its unit and an example that fits', () => {
    expect(
      Object.entries(document.components.schemas).flatMap(([name, schema]) =>
        schemaProblems(name, schema),
      ),
    ).toEqual([]);
  });
});
