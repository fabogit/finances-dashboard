import { z } from 'zod';
import { AccountErrorCode } from './api-error-codes.js';

/**
 * The body of every error response, written by the global exception filter
 * (AllExceptionsFilter): one shape for every status, with the code in `error`
 * (D-140). `apiErrorsOf` documents it in Swagger as the component `ApiError`.
 */
export const apiErrorSchema = z
  .object({
    statusCode: z
      .int()
      .min(400)
      .max(599)
      .meta({ description: 'The HTTP status of the response', example: 404 }),
    timestamp: z.iso.datetime().meta({
      description: 'When the error was answered, in UTC',
      example: '2026-03-01T10:00:00.000Z',
    }),
    path: z.string().meta({
      description: 'The path of the request, with its query string',
      example: '/api/v1/accounts/7c1e9f0a-3b52-4d8e-9a61-2f0c5b7d8e14',
    }),
    message: z.string().meta({
      description:
        'What went wrong, for a person to read. A field that fails validation comes with its path, `name: …`, and several are joined by a comma',
      example: 'Account not found',
    }),
    error: z.string().meta({
      description:
        'The code of the error, for a client to act on: a code of the API, or the name of the status when there is none',
      example: AccountErrorCode.ACCOUNT_NOT_FOUND,
    }),
  })
  .meta({ id: 'ApiError' });

export type ApiError = z.infer<typeof apiErrorSchema>;
