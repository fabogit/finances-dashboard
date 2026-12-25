/**
 * What a form may add to its file in `Content-Length`, in bytes: the
 * boundaries, the headers of each part and the text fields. A form with one
 * file adds less than 1 KiB; the rest is room for the fields of a route.
 */
export const UPLOAD_FORM_MARGIN_BYTES = 64 * 1024;

/**
 * How long, in milliseconds, a connection stays open after an upload was
 * refused, for a client that neither closes it nor sends enough to have it
 * closed. The answer has already left: this is the time to read it.
 */
export const UPLOAD_DISCARD_TIMEOUT_MS = 5000;
