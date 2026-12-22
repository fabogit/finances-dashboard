import type { ScopedPrismaClient } from './prisma.extension.js';

/*
 * `PrismaService` is the injection token of the scoped client and its type
 * (D-48). `$extends` returns a new client instead of changing the one it
 * extends, so the instance behind this token is the extended client that
 * `PrismaModule` builds, not an instance of this class: adding methods or
 * lifecycle hooks here does nothing. The interface merged with the class gives
 * the token the type of the extended client, so a repository injects
 * `PrismaService` and calls `this.prisma.account.findMany()`.
 *
 * Keep the two declarations alone in this file: in the file of a class that
 * injects the token, the test transform (oxc) emits the wrong constructor
 * metadata and Nest cannot resolve the dependency.
 *
 * [TECHNICAL DEBT] The merge needs two exceptions to a lint rule. Cost: the
 * compiler does not check that the class has the methods it declares. Fix: a
 * type and a constant with the same name, which need no exception:
 * `type PrismaService = ScopedPrismaClient` and `const PrismaService =
 * class {} as unknown as abstract new () => ScopedPrismaClient`.
 */

// oxlint-disable-next-line typescript/no-empty-object-type, typescript/no-unsafe-declaration-merging -- the interface carries the type of the scoped client
export interface PrismaService extends ScopedPrismaClient {}

// A class, so that the token is a value Nest can use.
// oxlint-disable-next-line typescript/no-unsafe-declaration-merging -- merges with the interface above on purpose: Nest provides the scoped client, nothing instantiates this class
export abstract class PrismaService {}
