import {
  Global,
  Inject,
  Injectable,
  Logger,
  Module,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import { Env } from '../common/env.schema.js';
import { RequestContext } from '../request-context/request-context.js';
import { scopePrisma } from './prisma.extension.js';
import { PrismaService } from './prisma.service.js';

/**
 * The unscoped client. The token stays in this file and the module does not
 * export it: the application has no client without the user scope (D-129).
 */
const PRISMA_BASE = Symbol('PrismaBaseClient');

const logger = new Logger(PrismaService.name);

/**
 * The client every query goes through, with its query log: an extended client
 * has no `$on`, and the listeners of the base client also see the queries of
 * the extended one. The log has the text of a query and its duration, never its
 * parameters: they are the user's data (D-156).
 *
 * No listener for the `error` level: every error it would see is thrown to the
 * query's caller, the exception filter logs the unexpected ones with their
 * stack, and the expected ones (a row not found, a foreign key violation)
 * would be logged as errors with an empty message, since the event carries no
 * code.
 */
function createBaseClient(databaseUrl: string): PrismaClient {
  const client = new PrismaClient<Prisma.PrismaClientOptions, 'query'>({
    adapter: new PrismaPg({ connectionString: databaseUrl }),
    log: [
      { emit: 'event', level: 'query' },
      { emit: 'stdout', level: 'info' },
      { emit: 'stdout', level: 'warn' },
    ],
  });
  client.$on('query', (e: Prisma.QueryEvent) => {
    logger.debug(`Query: ${e.query}`);
    logger.debug(`Duration: ${e.duration}ms`);
  });
  return client;
}

/**
 * Connects and disconnects the base client. A provider of its own: the
 * extended client forwards the methods of the client it extends, so hooks on
 * a class that the extended client wrapped would run twice, the second time
 * on the extended client.
 */
@Injectable()
class PrismaLifecycle implements OnModuleInit, OnModuleDestroy {
  constructor(@Inject(PRISMA_BASE) private readonly base: PrismaClient) {}

  async onModuleInit() {
    try {
      await this.base.$connect();
      // `$connect` only creates the pool: a query tells whether it answers.
      await this.base.$queryRaw`SELECT 1`;
      logger.log('✅ Prisma connected to PostgreSQL');
    } catch (err) {
      logger.error('❌ Failed to connect to PostgreSQL', err);
    }
  }

  async onModuleDestroy() {
    await this.base.$disconnect();
  }
}

/**
 * Provides `PrismaService`, the client scoped to the user of the request, to
 * every module, and connects it to the database. The unscoped client is not
 * exported (D-129).
 */
@Global()
@Module({
  providers: [
    {
      provide: PRISMA_BASE,
      useFactory: (config: ConfigService<Env, true>) =>
        createBaseClient(config.get('DATABASE_URL', { infer: true })),
      inject: [ConfigService],
    },
    PrismaLifecycle,
    {
      provide: PrismaService,
      // The return type is the check that the token gives the scoped client.
      useFactory: (
        base: PrismaClient,
        cls: ClsService<RequestContext>,
      ): PrismaService => scopePrisma(base, cls),
      inject: [PRISMA_BASE, ClsService],
    },
  ],
  exports: [PrismaService],
})
export class PrismaModule {}
