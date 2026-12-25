/**
 * The file `@UploadedFile()` gives on a route with `@FileUpload()`: the part of
 * Multer's file that the core reads, typed here because `@types/multer` brings
 * Express with it (ADR-0011).
 */
export interface UploadedFileData {
  /**
   * The name the client gave the file: text of the user, never a path. It can
   * hold line breaks, so it does not go in the log as it is.
   */
  originalname: string;
  /** Its size in bytes: 0 for an empty file, which the upload accepts. */
  size: number;
  buffer: Buffer;
}
