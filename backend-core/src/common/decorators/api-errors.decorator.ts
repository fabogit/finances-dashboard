import { applyDecorators, HttpStatus } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';

/** The error codes of a module, with their status and what they mean. */
type ApiErrorTable = Record<
  string,
  { status: HttpStatus; description: string }
>;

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
 * header, besides the `400` every route answers to a failed validation, whose
 * message starts with the path of the field. Bodies follow the global
 * exception filter, `{ statusCode, timestamp, path, message, error }`;
 * `error` carries the code (D-140).
 */
export function apiErrorsOf<T extends ApiErrorTable>(table: T) {
  return (...codes: (keyof T & string)[]) => {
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
        description:
          'A field fails validation; the message starts with its path (`error: Bad Request`)',
      }),
      ...[...byStatus].map(([status, lines]) =>
        ApiResponse({
          status,
          description: lines.join('; '),
          headers:
            status === HttpStatus.SERVICE_UNAVAILABLE
              ? RETRY_AFTER_HEADER
              : undefined,
        }),
      ),
    );
  };
}
