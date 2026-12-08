import { PrismaClient } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import { RequestContext } from '../request-context/request-context.js';
import { scopeArgs } from './user-scope.js';

/**
 * Extends `base` so that every model query is scoped to the user of the
 * request context (D-48, `scopeArgs`). The user is read when the query runs,
 * not when it is built: a `PrismaPromise` starts at its `await`, so code that
 * opens a context must await inside it, `cls.runWith({ userId }, async () =>
 * await …)`, or the query runs outside and throws.
 */
export function scopePrisma(
  base: PrismaClient,
  cls: ClsService<RequestContext>,
) {
  return base.$extends({
    name: 'user-scope',
    query: {
      $allModels: {
        $allOperations({ model, operation, args, query }) {
          return query(
            scopeArgs(model, operation, args, cls.get('userId')) as typeof args,
          );
        },
      },
    },
  });
}

/** The client the application uses: every model query scoped to the user. */
export type ScopedPrismaClient = ReturnType<typeof scopePrisma>;
