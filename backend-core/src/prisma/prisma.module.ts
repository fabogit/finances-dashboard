import { Module, Global } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from '../common/env.schema.js';
import { PrismaService } from './prisma.service.js';

@Global()
@Module({
  imports: [],
  exports: [PrismaService],
  providers: [
    {
      provide: PrismaService,
      useFactory: (configService: ConfigService<Env, true>) =>
        new PrismaService(configService.get('DATABASE_URL', { infer: true })),
      inject: [ConfigService],
    },
  ],
})
export class PrismaModule {}
