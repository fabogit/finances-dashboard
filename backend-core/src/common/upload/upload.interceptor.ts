import {
  BadRequestException,
  CallHandler,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  mixin,
  NestInterceptor,
  PayloadTooLargeException,
  Type,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FileInterceptor } from '@nestjs/platform-node';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Observable, throwError } from 'rxjs';
import type { Env } from '../env.schema.js';
import { closeAfterReply } from './close-unread.js';
import { formatUploadLimit } from './upload-limit.js';
import { UPLOAD_FORM_MARGIN_BYTES } from './upload.constants.js';
import { uploadStorage } from './upload.storage.js';

/**
 * The interceptor of `@FileUpload()`: it refuses a request by its declared
 * size, before anything reads the form, then has Multer read one file from
 * `field` and apply the exact limit to it. An interceptor, so that it runs
 * after the checks of `configureApp` and after the guards. The bytes are not
 * counted: HTTP reads no more than the declared length.
 *
 * The limit is read at every request, because a decorator runs before the
 * configuration is loaded.
 */
export function UploadInterceptor(field: string): Type<NestInterceptor> {
  const Multer = FileInterceptor(field);

  class MixinUploadInterceptor implements NestInterceptor {
    private readonly multer: NestInterceptor;

    constructor(
      @Inject(ConfigService) private readonly config: ConfigService<Env, true>,
    ) {
      this.multer = new Multer({
        storage: uploadStorage,
        limits: () => ({
          fileSize: this.maxBytes,
          // A text is kept in pieces until it ends, as the client cuts it.
          fieldSize: UPLOAD_FORM_MARGIN_BYTES,
        }),
        // Browsers send the name of the file in UTF-8; Multer reads latin1.
        defParamCharset: 'utf8',
      });
    }

    async intercept(
      context: ExecutionContext,
      next: CallHandler,
    ): Promise<Observable<unknown>> {
      const http = context.switchToHttp();
      const req = http.getRequest<IncomingMessage & { file?: unknown }>();
      const res = http.getResponse<ServerResponse>();

      const refusal = this.refusalOf(req.headers['content-length']);
      if (refusal) {
        closeAfterReply(req, res, this.maxBytes);
        throw refusal;
      }

      try {
        return await this.multer.intercept(context, {
          // Multer lets a request with no file through.
          handle: () =>
            req.file ? next.handle() : throwError(() => this.notOneFile()),
        });
      } catch (error) {
        if (error instanceof PayloadTooLargeException) throw this.tooLarge();
        // The rest of what Multer refuses, and a client that went away before
        // the end. Its messages repeat names written by the client, which
        // would reach the log.
        if (error instanceof HttpException || !req.readableEnded) {
          throw this.notOneFile(error);
        }
        throw error;
      }
    }

    private get maxBytes(): number {
      return this.config.get('UPLOAD_MAX_BYTES', { infer: true });
    }

    /** The error for a declared size, or none if the form can be read. */
    private refusalOf(length: string | undefined): HttpException | undefined {
      if (length === undefined) {
        return new HttpException(
          HttpException.createBody(
            'An upload must declare its size in Content-Length',
            'UPLOAD_LENGTH_REQUIRED',
            HttpStatus.LENGTH_REQUIRED,
          ),
          HttpStatus.LENGTH_REQUIRED,
        );
      }
      return Number(length) > this.maxBytes + UPLOAD_FORM_MARGIN_BYTES
        ? this.tooLarge()
        : undefined;
    }

    private tooLarge(): HttpException {
      return new PayloadTooLargeException(
        `The upload is over the limit of ${formatUploadLimit(this.maxBytes)}`,
        'UPLOAD_TOO_LARGE',
      );
    }

    private notOneFile(cause?: unknown): HttpException {
      return new BadRequestException(
        `The body must be a form (multipart/form-data) with one file, in the field \`${field}\`, and no text over ${formatUploadLimit(UPLOAD_FORM_MARGIN_BYTES)}`,
        { cause },
      );
    }
  }

  return mixin(MixinUploadInterceptor);
}
