import { PrismaClient } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import { RequestContext } from '../request-context/request-context.js';
import {
  MissingUserContextError,
  scopeArgs,
  UnscopedOperationError,
} from './user-scope.js';

/**
 * Extends `base` so that every model query is scoped to the user of the
 * request context (D-48, `scopeArgs`). The user is read when the query runs,
 * not when it is built: a `PrismaPromise` starts at its `await`, so code that
 * opens a context must await inside it, `cls.runWith({ userId }, async () =>
 * await …)`, or the query runs outside and throws.
 *
 * Raw SQL does not reach `scopeArgs`: each raw query filters on the user
 * itself, with the template forms, `$queryRaw` and `$executeRaw`, which bind
 * their values; with no user in the context they throw before the database,
 * like a model query (D-128), and otherwise pass unchanged.
 * `$queryRawUnsafe` and `$executeRawUnsafe` take a string that a value can end
 * up concatenated into, and are refused.
 */
export function scopePrisma(
  base: PrismaClient,
  cls: ClsService<RequestContext>,
) {
  return base.$extends({
    name: 'user-scope',
    query: {
      $queryRawUnsafe() {
        throw new UnscopedOperationError(
          'client',
          '$queryRawUnsafe',
          'write the query as a template, with $queryRaw',
        );
      },
      $queryRaw({ args, query }) {
        if (!cls.get('userId')) {
          throw new MissingUserContextError('client', '$queryRaw');
        }
        return query(args);
      },
      $executeRaw({ args, query }) {
        if (!cls.get('userId')) {
          throw new MissingUserContextError('client', '$executeRaw');
        }
        return query(args);
      },
      $executeRawUnsafe() {
        throw new UnscopedOperationError(
          'client',
          '$executeRawUnsafe',
          'write the query as a template, with $executeRaw',
        );
      },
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
