import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import { ClsService } from 'nestjs-cls';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { ROWS } from './rows.js';

/**
 * Routes that exist only in the test application. The core has no domain
 * route while the v1 modules are retired (#148), so the tests of the
 * cross-cutting behaviour (body parsing, headers, CORS, static fallback,
 * Swagger paths, request context) run against these.
 */
@Controller('test')
export class TestRoutesController {
  constructor(
    private readonly cls: ClsService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  /** Accepts any body: the body parser rejects a bad one before the handler. */
  @Post('echo')
  echo(@Body() body: unknown): unknown {
    return body;
  }

  @Get('ping')
  @ApiResponse({ status: HttpStatus.OK, description: 'Always answers' })
  ping(): { ok: true } {
    return { ok: true };
  }

  /** The user of the request context: the fixed user until authentication (D-48). */
  @Get('whoami')
  whoami(): { userId: string | undefined } {
    return { userId: this.cls.get<string | undefined>('userId') };
  }

  /**
   * Writes one row of a model with the body as its data, through the scoped
   * client as the user of the request, and answers the row. Lets a test see
   * what an HTTP client gets back when the database rejects the write
   * (unique-scope, #158). Any error goes to the exception filter as it comes.
   */
  @Post('rows/:model')
  createRow(
    @Param('model') model: string,
    @Body() data: unknown,
  ): Promise<unknown> {
    if (!Object.hasOwn(ROWS, model)) throw new NotFoundException();
    const delegate = (
      this.prisma as unknown as Record<
        string,
        { create(args: { data: unknown }): Promise<unknown> }
      >
    )[model];
    return delegate.create({ data });
  }
}
