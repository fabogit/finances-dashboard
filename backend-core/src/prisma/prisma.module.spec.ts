import { Logger } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants.js';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { ClsModule } from 'nestjs-cls';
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

  // `$connect` only creates the pool of the driver adapter, so it succeeds
  // with no database there: the log follows a query.
  it('should log the failure, not a connection, when the database does not answer', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockReturnValue(undefined);
    const error = vi
      .spyOn(Logger.prototype, 'error')
      .mockReturnValue(undefined);
    // Nothing listens on port 1: the connection is refused at once.
    const url = 'postgresql://user:password@127.0.0.1:1/none';
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        ClsModule.forRoot({ global: true }),
        PrismaModule,
      ],
    })
      .overrideProvider(ConfigService)
      .useValue({ get: () => url })
      .compile();

    try {
      await moduleRef.init();

      expect(log).not.toHaveBeenCalledWith(
        expect.stringContaining('connected'),
      );
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('Failed to connect'),
        expect.anything(),
      );
    } finally {
      await moduleRef.close();
      vi.restoreAllMocks();
    }
  });
});
