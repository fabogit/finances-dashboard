import { Module } from '@nestjs/common';
import { ScienceService } from './science.service.js';
import { HttpModule } from '@nestjs/axios';
import { ConfigModule } from '@nestjs/config';

/**
 * The client of the computation service (backend-science). No route uses it
 * yet: #96 rebuilds it.
 */
@Module({
  imports: [HttpModule, ConfigModule],
  providers: [ScienceService],
  exports: [ScienceService],
})
export class ScienceModule {}
