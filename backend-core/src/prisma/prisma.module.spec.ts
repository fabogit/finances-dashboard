import { MODULE_METADATA } from '@nestjs/common/constants.js';
import { PrismaModule } from './prisma.module.js';
import { PrismaService } from './prisma.service.js';

// The application has no unscoped client (D-129): the module exports only the
// extended one, and the base client stays inside it.
describe('PrismaModule', () => {
  it('should export only the scoped PrismaService', () => {
    expect(
      Reflect.getMetadata(MODULE_METADATA.EXPORTS, PrismaModule) as unknown[],
    ).toEqual([PrismaService]);
  });
});
