import { Module } from '@nestjs/common';
import { ServeStaticModule } from '@nestjs/serve-static';
import { join } from 'path';
import { ConfigModule } from '@nestjs/config';
import { ClockModule } from './common/clock.js';
import { envSchema, NodeEnv } from './common/env.schema.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { RequestContextModule } from './request-context/request-context.module.js';
import { AccountsModule } from './modules/accounts/accounts.module.js';
import { CategoriesModule } from './modules/categories/categories.module.js';
import { ImportTemplatesModule } from './modules/import-templates/import-templates.module.js';
import { ImportsModule } from './modules/imports/imports.module.js';
import { PayeesModule } from './modules/payees/payees.module.js';
import { RulesModule } from './modules/rules/rules.module.js';
import { ScienceModule } from './modules/science/science.module.js';
import { TransactionsModule } from './modules/transactions/transactions.module.js';

/**
 * The modules of the core. What is set on the application itself, such as the
 * validation pipes and the error filter, is in `configureApp`.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath:
        process.env.NODE_ENV === NodeEnv.PRODUCTION ? undefined : '.env.local',
      validationSchema: envSchema,
    }),
    ServeStaticModule.forRoot({
      rootPath: join(import.meta.dirname, 'public'),
      exclude: ['/api/{*path}'],
    }),
    ClockModule,
    RequestContextModule,
    PrismaModule,
    ScienceModule,
    AccountsModule,
    CategoriesModule,
    ImportTemplatesModule,
    ImportsModule,
    PayeesModule,
    RulesModule,
    TransactionsModule,
  ],
  controllers: [],
  providers: [],
})
export class AppModule {}
