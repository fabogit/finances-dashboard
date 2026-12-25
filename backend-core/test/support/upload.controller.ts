import {
  Controller,
  HttpStatus,
  Post,
  SerializeOptions,
  UploadedFile,
} from '@nestjs/common';
import { ApiOperation, ApiResponse } from '@nestjs/swagger';
import { z } from 'zod';
import { FileUpload } from '../../src/common/upload/file-upload.decorator.js';
import type { UploadedFileData } from '../../src/common/upload/uploaded-file.js';

const uploadedSchema = z.object({ name: z.string(), size: z.int() });

/**
 * An upload route that exists only in the test application, as those of
 * `TestRoutesController`: it answers what `@FileUpload()` hands to a route.
 */
@Controller('test')
export class TestUploadController {
  @Post('upload')
  @ApiOperation({ summary: 'Answers the name and the size of the file' })
  @FileUpload('file')
  @SerializeOptions({ schema: uploadedSchema })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description: 'The file',
    standardSchema: uploadedSchema,
  })
  upload(
    @UploadedFile() file: UploadedFileData,
  ): z.infer<typeof uploadedSchema> {
    return { name: file.originalname, size: file.size };
  }
}
