import type { ScopedPrismaClient } from './prisma.extension.js';

/*
 * `PrismaService` is the injection token of the scoped client and its type
 * (D-48): a repository injects `PrismaService` and calls
 * `this.prisma.account.findMany()`. `$extends` returns a new client instead of
 * changing the one it extends, so what stands behind the token is the extended
 * client that `PrismaModule` builds. Nothing instantiates the class below: a
 * method or a lifecycle hook added to it would do nothing.
 *
 * The compiler does not check `as unknown as`. What makes the type of the token
 * true is the factory of `PrismaModule`, whose return type is `PrismaService`.
 * Inject it with `@Inject(PrismaService)`, as Nest asks for a token that is not
 * a class of its own.
 *
 * Keep the two declarations alone in this file: in the file of a class that
 * injects the token, the test transform (oxc) emits the wrong constructor
 * metadata and Nest cannot resolve the dependency.
 */

export type PrismaService = ScopedPrismaClient;

/**
 * The injection token of the scoped client. A class, so that Nest can use it
 * as a token and `app.get()` infers its type.
 */
export const PrismaService =
  class {} as unknown as abstract new () => ScopedPrismaClient;
