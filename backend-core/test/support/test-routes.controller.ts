import {
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  SerializeOptions,
} from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import { z } from 'zod';
import { ForecastRequestPayload } from '../../src/modules/science/dto/forecast-request.dto.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { ROWS } from './rows.js';

/** A body validated through Standard Schema (ADR-0010). */
const zodBodySchema = z.object({
  name: z.string().trim().min(1),
  amount: z.int(),
});

/** The response of the Zod route: `secret` is dropped, `amount` must be an integer. */
const zodResponseSchema = z.object({
  name: z.string(),
  amount: z.int(),
});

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

  /**
   * A body checked by the global `ValidationPipe` through a class-validator
   * DTO, as the science client's DTOs still are until #96 (ADR-0010: the two
   * systems run side by side).
   */
  @Post('validated/class')
  validatedByClass(@Body() body: ForecastRequestPayload): unknown {
    return body;
  }

  /**
   * A body checked by the global `StandardSchemaValidationPipe`, and a
   * response shaped by the global `StandardSchemaSerializerInterceptor`. The
   * handler adds `secret`, which the response schema drops.
   */
  @Post('validated/zod')
  @SerializeOptions({ schema: zodResponseSchema })
  validatedByZod(
    @Body({ schema: zodBodySchema }) body: z.infer<typeof zodBodySchema>,
  ): unknown {
    return { ...body, secret: 'not in the response' };
  }

  /** A response that breaks its schema: a server bug, answered 500. */
  @Post('validated/zod-broken-response')
  @SerializeOptions({ schema: zodResponseSchema })
  brokenResponse(): unknown {
    return { name: 'x', amount: 0.5 };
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

  /**
   * Deletes one row of a model through the scoped client, as the user of the
   * request. Lets a test see what an HTTP client gets back when a foreign key
   * refuses the delete (#164). Any error goes to the exception filter.
   */
  @Delete('rows/:model/:id')
  deleteRow(
    @Param('model') model: string,
    @Param('id') id: string,
  ): Promise<unknown> {
    if (!Object.hasOwn(ROWS, model)) throw new NotFoundException();
    const delegate = (
      this.prisma as unknown as Record<
        string,
        { delete(args: { where: { id: string } }): Promise<unknown> }
      >
    )[model];
    return delegate.delete({ where: { id } });
  }

  /**
   * The same delete in raw SQL, which does not go through the extension:
   * the user of the request is in the query. The table is the model's, named
   * only from the models of `ROWS`; the id and the user are bound values.
   */
  @Delete('raw/rows/:model/:id')
  async deleteRowRaw(
    @Param('model') model: string,
    @Param('id') id: string,
  ): Promise<{ count: number }> {
    const table = Object.values(Prisma.ModelName).find(
      (name) => name[0].toLowerCase() + name.slice(1) === model,
    );
    if (!Object.hasOwn(ROWS, model) || table === undefined) {
      throw new NotFoundException();
    }
    const userId = this.cls.get<string>('userId');
    const raw = this.prisma as unknown as {
      $executeRaw(query: Prisma.Sql): Promise<number>;
    };
    const count = await raw.$executeRaw(
      Prisma.sql`DELETE FROM ${Prisma.raw(`"${table}"`)} WHERE "id" = ${id}::uuid AND "userId" = ${userId}::uuid`,
    );
    return { count };
  }
}
