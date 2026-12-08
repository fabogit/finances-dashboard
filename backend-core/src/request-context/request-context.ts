import type { ClsStore } from 'nestjs-cls';

/**
 * What the request context holds (`nestjs-cls`). `userId` is the user the
 * request runs as: the fixed user of the configuration until authentication
 * exists, then the one a JWT guard sets (D-48, #62, #63). Outside a request it
 * is unset unless code opens a context with `cls.runWith({ userId }, …)`.
 */
export interface RequestContext extends ClsStore {
  userId?: string;
}
