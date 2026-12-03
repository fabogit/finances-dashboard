import { Module } from '@nestjs/common';
import { AppModule } from '../../src/app.module.js';
import { TestRoutesController } from './test-routes.controller.js';

/** The application plus the test-only routes; never imported from `src/`. */
@Module({
  imports: [AppModule],
  controllers: [TestRoutesController],
})
export class TestAppModule {}
