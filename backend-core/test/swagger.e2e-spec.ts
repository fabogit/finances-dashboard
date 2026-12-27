import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Server } from 'http';
import { createFullApp } from './create-app.js';

const { version } = JSON.parse(
  readFileSync(join(import.meta.dirname, '../package.json'), 'utf8'),
) as { version: string };

interface OpenApiOperation {
  tags?: string[];
  parameters?: { name: string; in: string }[];
  requestBody?: { content: Record<string, { schema: unknown }> };
  responses: Record<
    string,
    { description?: string; content?: unknown; headers?: unknown }
  >;
}

interface OpenApiDocument {
  openapi: string;
  info: { title: string; version: string };
  paths: Record<string, Record<string, OpenApiOperation>>;
  components: { schemas: Record<string, unknown> };
}

// Built as in main.ts, on the Node adapter (ADR-0011), which serves the Swagger
// UI assets through useStaticAssets().
describe('Swagger (E2E)', () => {
  let app: INestApplication;
  let server: Server;

  beforeAll(async () => {
    app = await createFullApp();
    server = app.getHttpServer() as Server;
  });

  afterAll(async () => {
    await app.close();
  });

  it('/docs (GET) - Should serve the Swagger UI', async () => {
    const res = await request(server)
      .get('/docs')
      .expect(200)
      .expect('Content-Type', /html/);

    expect(res.text).toContain('swagger-ui');
  });

  it('/docs/swagger-ui-bundle.js (GET) - Should serve the UI assets', async () => {
    await request(server)
      .get('/docs/swagger-ui-bundle.js')
      .expect(200)
      .expect('Content-Type', /javascript/);
  });

  it('/docs-json (GET) - Should serve the OpenAPI document of the API', async () => {
    const res = await request(server)
      .get('/docs-json')
      .expect(200)
      .expect('Content-Type', /json/);

    const document = res.body as OpenApiDocument;
    expect(document.openapi).toMatch(/^3\./);
    expect(document.info).toEqual(
      expect.objectContaining({ title: 'Finance Dashboard API', version }),
    );
    // Routes carry the global prefix and the URI version
    expect(
      Object.keys(document.paths['/api/v1/test/ping'].get.responses),
    ).toEqual(expect.arrayContaining(['200']));
  });

  // Every route of the accounts module, with its schemas from Zod and its
  // error codes (#91, ADR-0010).
  it('/docs-json (GET) - Should document every route of the accounts module', async () => {
    const res = await request(server).get('/docs-json').expect(200);
    const { paths, components } = res.body as OpenApiDocument;

    const expected: [string, string, string, string[]][] = [
      ['/api/v1/accounts', 'post', '201', ['400', '409']],
      ['/api/v1/accounts', 'get', '200', []],
      ['/api/v1/accounts/{id}', 'get', '200', ['400', '404']],
      [
        '/api/v1/accounts/{id}',
        'patch',
        '200',
        ['400', '404', '409', '422', '503'],
      ],
      [
        '/api/v1/accounts/{id}/starting-balance',
        'patch',
        '200',
        ['400', '404', '409', '422', '503'],
      ],
      ['/api/v1/accounts/{id}/balance', 'get', '200', ['400', '404']],
      ['/api/v1/accounts/{id}/balance-history', 'get', '200', ['400', '404']],
      [
        '/api/v1/accounts/{id}/balance-adjustments/preview',
        'post',
        '200',
        ['400', '404', '422'],
      ],
      [
        '/api/v1/accounts/{id}/balance-adjustments',
        'post',
        '200',
        ['400', '404', '409', '422', '503'],
      ],
      // Closing, reopening and deleting (#134).
      [
        '/api/v1/accounts/{id}/close',
        'post',
        '200',
        ['400', '404', '409', '422', '503'],
      ],
      ['/api/v1/accounts/{id}/reopen', 'post', '200', ['400', '404', '503']],
      ['/api/v1/accounts/{id}', 'delete', '204', ['400', '404', '409', '503']],
      [
        '/api/v1/accounts/{id}/forced-deletion/preview',
        'post',
        '200',
        ['400', '404', '409'],
      ],
      [
        '/api/v1/accounts/{id}/forced-deletion',
        'post',
        '200',
        ['400', '404', '409', '503'],
      ],
    ];
    for (const [path, method, success, errors] of expected) {
      const operation = paths[path]?.[method];
      expect(operation, `${method.toUpperCase()} ${path}`).toBeDefined();
      expect(operation.tags).toEqual(['Accounts']);
      expect(Object.keys(operation.responses).sort()).toEqual(
        [success, ...errors].sort(),
      );
      if (success === '204') {
        expect(operation.responses[success].content).toBeUndefined();
      } else {
        expect(operation.responses[success].content).toBeDefined();
      }
    }
    // The codes of a closure, by status (#134).
    const close = paths['/api/v1/accounts/{id}/close'].post.responses;
    expect(close['409'].description).toMatch(
      /ACCOUNT_CLOSED[\s\S]*ACCOUNT_HAS_FUTURE_TRANSACTIONS[\s\S]*CLOSING_BALANCE_OUT_OF_RANGE/,
    );
    expect(close['422'].description).toMatch(
      /TRANSFER_ACCOUNT_REQUIRED[\s\S]*CATEGORY_REQUIRED[\s\S]*TRANSFER_SAME_ACCOUNT[\s\S]*UNKNOWN_ACCOUNT[\s\S]*UNKNOWN_CATEGORY[\s\S]*COUNTERPART_BEFORE_STARTING_BALANCE[\s\S]*CATEGORY_NOT_ALLOWED/,
    );
    expect(
      paths['/api/v1/accounts/{id}'].delete.responses['409'].description,
    ).toMatch(
      /ACCOUNT_HAS_GOAL[\s\S]*ACCOUNT_HAS_TRANSACTIONS|ACCOUNT_HAS_TRANSACTIONS[\s\S]*ACCOUNT_HAS_GOAL/,
    );
    for (const path of [
      '/api/v1/accounts/{id}/forced-deletion/preview',
      '/api/v1/accounts/{id}/forced-deletion',
    ]) {
      expect(paths[path].post.responses['409'].description).toContain(
        'ACCOUNT_HAS_GOAL',
      );
    }
    for (const [path, method] of [
      ['/api/v1/accounts/{id}/close', 'post'],
      ['/api/v1/accounts/{id}/reopen', 'post'],
      ['/api/v1/accounts/{id}', 'delete'],
      ['/api/v1/accounts/{id}/forced-deletion', 'post'],
    ]) {
      const lifecycleBusy = paths[path][method].responses['503'];
      expect(lifecycleBusy.description).toContain('ACCOUNT_BUSY');
      expect(lifecycleBusy.headers).toHaveProperty('Retry-After');
    }
    expect(
      paths['/api/v1/accounts/{id}/starting-balance'].patch.responses['422']
        .description,
    ).toContain('STARTING_BALANCE_AFTER_TRANSACTION');
    // A busy account answers 503 with Retry-After (D-139, D-140).
    const busy =
      paths['/api/v1/accounts/{id}/balance-adjustments'].post.responses['503'];
    expect(busy.description).toContain('ACCOUNT_BUSY');
    expect(busy.headers).toHaveProperty('Retry-After');
    // A query schema is expanded into its parameters.
    expect(
      paths['/api/v1/accounts/{id}/balance'].get.parameters?.map((p) => [
        p.name,
        p.in,
      ]),
    ).toEqual([
      ['id', 'path'],
      ['date', 'query'],
    ]);
    expect(
      paths['/api/v1/accounts/{id}/balance-history'].get.parameters?.map(
        (p) => p.name,
      ),
    ).toEqual(['id', 'from', 'to']);
    expect(Object.keys(components.schemas)).toEqual(
      expect.arrayContaining([
        'Account',
        'CreateAccount',
        'UpdateAccount',
        'UpdateStartingBalance',
        'AccountBalance',
        'BalanceHistory',
        'SetBalance',
        'BalancePreview',
        'BalanceAdjustmentResult',
        'CloseAccount',
        'AccountClosure',
        'ForcedDeletion',
      ]),
    );
  });

  // Every route of the categories module, with its schemas from Zod and its
  // error codes (#92, ADR-0010).
  it('/docs-json (GET) - Should document every route of the categories module', async () => {
    const res = await request(server).get('/docs-json').expect(200);
    const { paths, components } = res.body as OpenApiDocument;

    const groups = 'Category groups';
    const categories = 'Categories';
    const expected: [string, string, string, string, string[]][] = [
      ['/api/v1/category-groups', 'post', groups, '201', ['400', '409']],
      ['/api/v1/category-groups', 'get', groups, '200', []],
      [
        '/api/v1/category-groups/{id}',
        'patch',
        groups,
        '200',
        ['400', '404', '409'],
      ],
      [
        '/api/v1/category-groups/{id}/deletion/preview',
        'post',
        groups,
        '200',
        ['400', '404', '422'],
      ],
      [
        '/api/v1/category-groups/{id}/deletion',
        'post',
        groups,
        '200',
        ['400', '404', '422', '503'],
      ],
      ['/api/v1/categories', 'post', categories, '201', ['400', '409', '422']],
      [
        '/api/v1/categories/{id}',
        'patch',
        categories,
        '200',
        ['400', '404', '409', '422', '503'],
      ],
      [
        '/api/v1/categories/{id}/deletion/preview',
        'post',
        categories,
        '200',
        ['400', '404', '422'],
      ],
      [
        '/api/v1/categories/{id}/deletion',
        'post',
        categories,
        '200',
        ['400', '404', '422', '503'],
      ],
    ];
    for (const [path, method, tag, success, errors] of expected) {
      const operation = paths[path]?.[method];
      expect(operation, `${method.toUpperCase()} ${path}`).toBeDefined();
      expect(operation.tags).toEqual([tag]);
      expect(Object.keys(operation.responses).sort()).toEqual(
        [success, ...errors].sort(),
      );
      expect(operation.responses[success].content).toBeDefined();
    }
    expect(
      paths['/api/v1/categories/{id}'].patch.responses['422'].description,
    ).toEqual(
      expect.stringMatching(
        /UNKNOWN_GROUP[\s\S]*INCOME_SPENDING_MISMATCH[\s\S]*EXPENSE_TYPE_ON_INCOME/,
      ),
    );
    expect(
      paths['/api/v1/category-groups/{id}/deletion'].post.responses['422']
        .description,
    ).toContain('DELETION_TARGET_IN_GROUP');
    // A busy deletion answers 503 with Retry-After (D-139, D-140).
    for (const path of [
      '/api/v1/category-groups/{id}/deletion',
      '/api/v1/categories/{id}/deletion',
    ]) {
      const busy = paths[path].post.responses['503'];
      expect(busy.description).toContain('CATEGORY_BUSY');
      expect(busy.headers).toHaveProperty('Retry-After');
    }
    // A move can be the side the database aborts in a deadlock (D-141).
    expect(
      paths['/api/v1/categories/{id}'].patch.responses['503'].headers,
    ).toHaveProperty('Retry-After');
    expect(Object.keys(components.schemas)).toEqual(
      expect.arrayContaining([
        'CategoryGroup',
        'Category',
        'CreateCategoryGroup',
        'UpdateCategoryGroup',
        'CreateCategory',
        'UpdateCategory',
        'CategoryDeletionRequest',
        'CategoryDeletionPreview',
        'CategoryDeletionResult',
        'CategoryGroupDeletionPreview',
        'CategoryGroupDeletionResult',
      ]),
    );
  });

  // Every route of the payees module, with its schemas from Zod and its error
  // codes (#79, ADR-0010).
  it('/docs-json (GET) - Should document every route of the payees module', async () => {
    const res = await request(server).get('/docs-json').expect(200);
    const { paths, components } = res.body as OpenApiDocument;

    const expected: [string, string, string, string[]][] = [
      ['', 'get', '200', []],
      ['', 'post', '201', ['400', '409', '422', '503']],
      ['/{id}', 'patch', '200', ['400', '404', '409', '422', '503']],
      ['/{id}/merge/preview', 'post', '200', ['400', '404', '422']],
      ['/{id}/merge', 'post', '200', ['400', '404', '422', '503']],
      ['/{id}/deletion/preview', 'post', '200', ['400', '404']],
      ['/{id}/deletion', 'post', '200', ['400', '404', '503']],
    ];
    for (const [path, method, success, errors] of expected) {
      const operation = paths[`/api/v1/payees${path}`]?.[method];
      expect(operation, `${method.toUpperCase()} ${path}`).toBeDefined();
      expect(operation.tags).toEqual(['Payees']);
      expect(Object.keys(operation.responses).toSorted()).toEqual(
        [success, ...errors].toSorted(),
      );
      expect(operation.responses[success].content).toBeDefined();
      if (errors.includes('503')) {
        const busy = operation.responses['503'];
        expect(busy.description).toContain('PAYEE_BUSY');
        expect(busy.headers).toHaveProperty('Retry-After');
      }
    }
    expect(Object.keys(components.schemas)).toEqual(
      expect.arrayContaining([
        'Payee',
        'CreatePayee',
        'UpdatePayee',
        'PayeeChangeCounts',
        'PayeeMergeRequest',
        'PayeeMergePreview',
        'PayeeMergeResult',
        'PayeeDeletionPreview',
        'PayeeDeletionResult',
      ]),
    );
  });

  // Every route of the import templates module, with its schemas from Zod and
  // its error codes (#189, ADR-0010).
  it('/docs-json (GET) - Should document every route of the import templates module', async () => {
    const res = await request(server).get('/docs-json').expect(200);
    const { paths, components } = res.body as OpenApiDocument;

    const expected: [string, string, string, string[]][] = [
      ['', 'get', '200', []],
      ['', 'post', '201', ['400', '409', '422', '503']],
      ['/{id}', 'patch', '200', ['400', '404', '409', '422', '503']],
      ['/{id}', 'delete', '204', ['400', '404', '503']],
    ];
    for (const [path, method, success, errors] of expected) {
      const operation = paths[`/api/v1/import-templates${path}`]?.[method];
      expect(operation, `${method.toUpperCase()} ${path}`).toBeDefined();
      expect(operation.tags).toEqual(['Import templates']);
      expect(Object.keys(operation.responses).toSorted()).toEqual(
        [success, ...errors].toSorted(),
      );
      if (errors.includes('503')) {
        const busy = operation.responses['503'];
        expect(busy.description).toContain('IMPORT_TEMPLATE_BUSY');
        expect(busy.headers).toHaveProperty('Retry-After');
      }
    }
    expect(Object.keys(components.schemas)).toEqual(
      expect.arrayContaining([
        'ImportTemplate',
        'CreateImportTemplate',
        'UpdateImportTemplate',
        'ImportColumns',
        'ImportCategoryMapping',
        'ImportCategoryMappingInput',
      ]),
    );
  });

  // Every route of the rules module, with its schemas from Zod and its error
  // codes (#79, ADR-0010).
  it('/docs-json (GET) - Should document every route of the rules module', async () => {
    const res = await request(server).get('/docs-json').expect(200);
    const { paths, components } = res.body as OpenApiDocument;

    const expected: [string, string, string, string[], string?][] = [
      ['', 'get', '200', []],
      ['', 'post', '201', ['400', '422', '503'], 'RULES_BUSY'],
      ['/{id}', 'patch', '200', ['400', '404', '422', '503'], 'RULES_BUSY'],
      ['/{id}', 'delete', '204', ['400', '404', '503'], 'RULES_BUSY'],
      ['/{id}/move', 'post', '200', ['400', '404', '422', '503'], 'RULES_BUSY'],
      ['/application/preview', 'post', '200', ['400', '422']],
      [
        '/application',
        'post',
        '200',
        ['400', '409', '422', '503'],
        'ACCOUNT_BUSY',
      ],
    ];
    for (const [path, method, success, errors, busyCode] of expected) {
      const operation = paths[`/api/v1/rules${path}`]?.[method];
      expect(operation, `${method.toUpperCase()} ${path}`).toBeDefined();
      expect(operation.tags).toEqual(['Rules']);
      expect(Object.keys(operation.responses).toSorted()).toEqual(
        [success, ...errors].toSorted(),
      );
      if (busyCode) {
        const busy = operation.responses['503'];
        expect(busy.description).toContain(busyCode);
        expect(busy.headers).toHaveProperty('Retry-After');
      }
    }
    expect(
      paths['/api/v1/rules/application'].post.responses['409'].description,
    ).toContain('PREVIEW_OUTDATED');
    expect(Object.keys(components.schemas)).toEqual(
      expect.arrayContaining([
        'Rule',
        'RuleCondition',
        'RuleAction',
        'RuleConditionInput',
        'RuleActionInput',
        'CreateRule',
        'UpdateRule',
        'MoveRule',
        'RuleApplicationPreviewRequest',
        'RuleApplicationPreview',
        'RuleApplicationRequest',
        'RuleApplicationResult',
      ]),
    );
  });

  // Every route of the transactions module, transfers included, with its
  // schemas from Zod and its error codes (#74, ADR-0010).
  it('/docs-json (GET) - Should document every route of the transactions module', async () => {
    const res = await request(server).get('/docs-json').expect(200);
    const { paths, components } = res.body as OpenApiDocument;

    const transactions = 'Transactions';
    const transfers = 'Transfers';
    const expected: [string, string, string, string, string[]][] = [
      [
        '/api/v1/transactions',
        'post',
        transactions,
        '201',
        ['400', '409', '422', '503'],
      ],
      ['/api/v1/transactions/search', 'post', transactions, '200', ['400']],
      ['/api/v1/transactions/{id}', 'get', transactions, '200', ['400', '404']],
      [
        '/api/v1/transactions/{id}',
        'patch',
        transactions,
        '200',
        ['400', '404', '409', '422', '503'],
      ],
      [
        '/api/v1/transactions/{id}',
        'delete',
        transactions,
        '204',
        ['400', '404', '409', '503'],
      ],
      [
        '/api/v1/transfers',
        'post',
        transfers,
        '201',
        ['400', '409', '422', '503'],
      ],
      [
        '/api/v1/transfers/from-transaction',
        'post',
        transfers,
        '201',
        ['400', '409', '422', '503'],
      ],
      [
        '/api/v1/transfers/links',
        'post',
        transfers,
        '200',
        ['400', '409', '422', '503'],
      ],
    ];
    for (const [path, method, tag, success, errors] of expected) {
      const operation = paths[path]?.[method];
      expect(operation, `${method.toUpperCase()} ${path}`).toBeDefined();
      expect(operation.tags).toEqual([tag]);
      expect(Object.keys(operation.responses).sort()).toEqual(
        [success, ...errors].sort(),
      );
      if (success !== '204') {
        expect(operation.responses[success].content).toBeDefined();
      }
      // Every write waits for the account lock: 503 with Retry-After (D-139,
      // D-140, D-141).
      if (errors.includes('503')) {
        // A write refused on a closed account, from either side (D-115, #134).
        expect(operation.responses['409'].description).toContain(
          'ACCOUNT_CLOSED',
        );
        const busy = operation.responses['503'];
        expect(busy.description).toContain('ACCOUNT_BUSY');
        expect(busy.headers).toHaveProperty('Retry-After');
      }
    }
    expect(
      paths['/api/v1/transactions/{id}'].patch.responses['409'].description,
    ).toEqual(
      expect.stringMatching(
        /STARTING_BALANCE_READ_ONLY[\s\S]*KIND_NOT_CONVERTIBLE/,
      ),
    );
    expect(
      paths['/api/v1/transactions'].post.responses['422'].description,
    ).toEqual(
      expect.stringMatching(
        /UNKNOWN_ACCOUNT[\s\S]*UNKNOWN_CATEGORY[\s\S]*UNKNOWN_PAYEE[\s\S]*DATE_BEFORE_STARTING_BALANCE[\s\S]*CATEGORY_NOT_ALLOWED/,
      ),
    );
    expect(
      paths['/api/v1/transfers/from-transaction'].post.responses['422']
        .description,
    ).toEqual(
      expect.stringMatching(
        /UNKNOWN_TRANSACTION[\s\S]*NOT_TRANSFERABLE[\s\S]*COUNTERPART_BEFORE_STARTING_BALANCE/,
      ),
    );
    expect(
      paths['/api/v1/transfers/links'].post.responses['422'].description,
    ).toEqual(expect.stringMatching(/AMOUNTS_NOT_OPPOSITE[\s\S]*NOTES_DIFFER/));
    expect(Object.keys(components.schemas)).toEqual(
      expect.arrayContaining([
        'Transaction',
        'TransactionSearchPage',
        'TransferPair',
        'CreateTransaction',
        'UpdateTransaction',
        'SearchTransactions',
        'CreateTransfer',
        'TransferFromTransaction',
        'LinkTransfer',
      ]),
    );
  });

  // Without isArray, the document would promise one object.
  it('/docs-json (GET) - Should document a list as an array', async () => {
    const res = await request(server).get('/docs-json').expect(200);
    const { paths } = res.body as OpenApiDocument;

    for (const [path, component] of [
      ['/api/v1/accounts', 'Account'],
      ['/api/v1/category-groups', 'CategoryGroup'],
      ['/api/v1/import-templates', 'ImportTemplate'],
      ['/api/v1/payees', 'Payee'],
      ['/api/v1/rules', 'Rule'],
    ]) {
      expect(paths[path].get.responses['200'].content).toEqual({
        'application/json': {
          schema: {
            type: 'array',
            items: { $ref: `#/components/schemas/${component}` },
          },
        },
      });
    }
  });

  // A row the body names, deleted between the check of the module and the
  // write: the foreign key refuses it (D-143). Only the routes that take the
  // id of a row they do not lock.
  it('/docs-json (GET) - Should document DB_FOREIGN_KEY where a lost race can answer it', async () => {
    const res = await request(server).get('/docs-json').expect(200);
    const { paths } = res.body as OpenApiDocument;

    const documented = Object.entries(paths).flatMap(([path, operations]) =>
      Object.entries(operations)
        .filter(([, { responses }]) =>
          responses['409']?.description?.includes('`error: DB_FOREIGN_KEY`'),
        )
        .map(([method]) => `${method} ${path}`),
    );

    expect(documented.toSorted()).toEqual([
      'patch /api/v1/categories/{id}',
      'patch /api/v1/payees/{id}',
      'patch /api/v1/transactions/{id}',
      'post /api/v1/accounts/{id}/close',
      'post /api/v1/categories',
      'post /api/v1/payees',
      'post /api/v1/transactions',
      'post /api/v1/transfers',
      'post /api/v1/transfers/from-transaction',
    ]);
  });

  it('/docs-json (GET) - Should name every cause of ACCOUNT_BUSY', async () => {
    const res = await request(server).get('/docs-json').expect(200);
    const { paths } = res.body as OpenApiDocument;
    const busy = (path: string, method: string) =>
      paths[`/api/v1/${path}`][method].responses['503'].description;

    for (const text of [
      busy('accounts/{id}/forced-deletion', 'post'),
      busy('transactions/{id}', 'patch'),
    ]) {
      // The wait past the limit (D-139), the deadlock (D-141), and the second
      // change of the accounts to lock (D-144, D-147).
      expect(text).toMatch(/too long[\s\S]*deadlock[\s\S]*changed twice/);
    }
  });
});
