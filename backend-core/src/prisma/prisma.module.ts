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
 * The client every query goes through, with its log listeners: an extended
 * client has no `$on`, and the listeners of the base client also see the
 * queries of the extended one.
 */
function createBaseClient(databaseUrl: string): PrismaClient {
  const client = new PrismaClient<
    Prisma.PrismaClientOptions,
    'query' | 'error'
  >({
    adapter: new PrismaPg({ connectionString: databaseUrl }),
    log: [
      { emit: 'event', level: 'query' },
      { emit: 'event', level: 'error' },
      { emit: 'stdout', level: 'info' },
      { emit: 'stdout', level: 'warn' },
    ],
  });
  client.$on('query', (e: Prisma.QueryEvent) => {
    logger.debug(`Query: ${e.query}`);
    logger.debug(`Params: ${e.params}`);
    logger.debug(`Duration: ${e.duration}ms`);
  });
  client.$on('error', (e: Prisma.LogEvent) => {
    logger.error(`Prisma Error: ${e.message}`);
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
      logger.log('✅ Prisma connected to PostgreSQL');
    } catch (err) {
      logger.error('❌ Failed to connect to PostgreSQL', err);
    }
  }

  async onModuleDestroy() {
    await this.base.$disconnect();
  }
}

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
      useFactory: (base: PrismaClient, cls: ClsService<RequestContext>) =>
        scopePrisma(base, cls),
      inject: [PRISMA_BASE, ClsService],
    },
  ],
  exports: [PrismaService],
})
export class PrismaModule {}
