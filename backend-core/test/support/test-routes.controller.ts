import { Body, Controller, Get, HttpStatus, Post } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';

/**
 * Routes that exist only in the test application. The core has no domain
 * route while the v1 modules are retired (#148), so the tests of the
 * cross-cutting behaviour (body parsing, headers, CORS, static fallback,
 * Swagger paths) run against these.
 */
@Controller('test')
export class TestRoutesController {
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
}
