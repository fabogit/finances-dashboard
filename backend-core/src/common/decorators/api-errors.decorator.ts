import { applyDecorators, HttpStatus } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import type { ApiErrorCode } from '../api-error-codes.js';
import { apiErrorSchema } from '../api-error.schema.js';

/** What Swagger says of one code. */
interface ApiErrorEntry {
  status: HttpStatus;
  description: string;
}

/** The `400` of a route whose input is JSON, the URL or both. */
const INVALID_REQUEST =
  'The request is not valid (`error: Bad Request`). The message starts with the path of the field that fails, `name: …`; it has no path when the id in the URL, the body as a whole or its JSON is wrong';

/** The header of a 503 for a busy resource (D-140). */
const RETRY_AFTER_HEADER = {
  'Retry-After': {
    description: 'Seconds to wait before sending the same request again',
    schema: { type: 'integer' },
  },
};

/**
 * The decorator that documents the errors of a module's routes in Swagger,
 * from the table of its codes. On a route it takes the codes the route
 * answers and documents them grouped by status, a 503 with its `Retry-After`
 * header, besides the `400` every route with an input answers when it is not
 * valid, which `invalidRequest` describes. Every body is `apiErrorSchema`, as
 * the global exception filter writes it; `error` carries the code (D-140).
 */
export function apiErrorsOf<Code extends ApiErrorCode>(
  table: Record<Code, ApiErrorEntry>,
  invalidRequest: string = INVALID_REQUEST,
) {
  return (...codes: Code[]) => {
    const byStatus = new Map<HttpStatus, string[]>();
    for (const code of codes) {
      const { status, description } = table[code];
      byStatus.set(status, [
        ...(byStatus.get(status) ?? []),
        `\`error: ${code}\`: ${description}`,
      ]);
    }
    return applyDecorators(
      ApiResponse({
        status: HttpStatus.BAD_REQUEST,
        description: invalidRequest,
        standardSchema: apiErrorSchema,
      }),
      ...[...byStatus].map(([status, lines]) =>
        ApiResponse({
          status,
          description: lines.join('; '),
          standardSchema: apiErrorSchema,
          headers:
            status === HttpStatus.SERVICE_UNAVAILABLE
              ? RETRY_AFTER_HEADER
              : undefined,
        }),
      ),
    );
  };
}
