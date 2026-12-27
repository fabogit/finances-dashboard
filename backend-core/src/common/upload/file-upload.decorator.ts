import { applyDecorators, HttpStatus, UseInterceptors } from '@nestjs/common';
import { ApiBody, ApiConsumes } from '@nestjs/swagger';
import { UploadErrorCode } from '../api-error-codes.js';
import { apiErrorsOf } from '../decorators/api-errors.decorator.js';
import { UPLOAD_LIMIT_PLACEHOLDER } from './upload-limit.js';
import { UploadInterceptor } from './upload.interceptor.js';

const ApiUploadErrors = apiErrorsOf({
  [UploadErrorCode.UPLOAD_LENGTH_REQUIRED]: {
    status: HttpStatus.LENGTH_REQUIRED,
    description:
      'The request does not declare its size in `Content-Length`: it was sent in chunks, or has no body',
  },
  [UploadErrorCode.UPLOAD_TOO_LARGE]: {
    status: HttpStatus.PAYLOAD_TOO_LARGE,
    description: `The file is over the limit of ${UPLOAD_LIMIT_PLACEHOLDER}, or the form is over it with its other fields. When the declared size is far over, the connection is closed before the body is read`,
  },
});

/**
 * Makes a route take one file, in `field` of a form, of at most
 * `UPLOAD_MAX_BYTES` (#142). The route reads it with `@UploadedFile()`, as an
 * `UploadedFileData`, and always gets one: a request with no file, or with
 * more than one, answers `400`. An empty file passes, and so does any type of
 * file: what is in it is up to the route.
 *
 * It documents the form and its errors, the `400` included.
 */
export function FileUpload(field: string) {
  return applyDecorators(
    UseInterceptors(UploadInterceptor(field)),
    ApiConsumes('multipart/form-data'),
    ApiBody({
      schema: {
        type: 'object',
        required: [field],
        properties: { [field]: { type: 'string', format: 'binary' } },
      },
    }),
    ApiUploadErrors(
      UploadErrorCode.UPLOAD_LENGTH_REQUIRED,
      UploadErrorCode.UPLOAD_TOO_LARGE,
    ),
  );
}
