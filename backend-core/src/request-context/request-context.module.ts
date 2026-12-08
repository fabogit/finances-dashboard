import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClsModule, ClsService } from 'nestjs-cls';
import { Env } from '../common/env.schema.js';
import { RequestContext } from './request-context.js';

/**
 * Opens a request context for every request and puts in it the user the
 * request runs as (D-48). Until authentication exists that is `FIXED_USER_ID`;
 * afterwards a JWT guard sets it instead of the middleware's `setup`, and
 * nothing that reads the context changes (#62, #63).
 */
@Module({
  imports: [
    ClsModule.forRootAsync({
      global: true,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => {
        const fixedUserId = config.get('FIXED_USER_ID', { infer: true });
        return {
          middleware: {
            mount: true,
            setup: (cls: ClsService<RequestContext>) => {
              cls.set('userId', fixedUserId);
            },
          },
        };
      },
    }),
  ],
})
export class RequestContextModule {}
