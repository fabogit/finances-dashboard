import { Inject, Logger, Module, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClsModule, ClsService } from 'nestjs-cls';
import { Env } from '../common/env.schema.js';
import { PrismaService } from '../prisma/prisma.service.js';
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
export class RequestContextModule implements OnApplicationBootstrap {
  private readonly logger = new Logger(RequestContextModule.name);

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly cls: ClsService<RequestContext>,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  /**
   * Warns when the fixed user is not in the database: the core still starts,
   * and creates nothing, since the seed creates the user (#90). The check runs
   * as that user, through the scoped client.
   */
  async onApplicationBootstrap() {
    const userId = this.config.get('FIXED_USER_ID', { infer: true });
    try {
      const user = await this.cls.runWith({ userId }, async () => {
        return await this.prisma.user.findUnique({ where: { id: userId } });
      });
      if (!user) {
        this.logger.warn(
          `FIXED_USER_ID ${userId} is not in the database: create it with the seed`,
        );
      }
    } catch (err) {
      this.logger.warn(
        `Could not check FIXED_USER_ID ${userId}: ${(err as Error).message}`,
      );
    }
  }
}
