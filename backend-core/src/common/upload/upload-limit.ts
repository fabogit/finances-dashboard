/**
 * Stands for the limit in the OpenAPI texts: a decorator runs when its file is
 * loaded, before the configuration is read. `setupSwagger` replaces it with
 * `formatUploadLimit`.
 */
export const UPLOAD_LIMIT_PLACEHOLDER = '{UPLOAD_MAX_BYTES}';

/** The limit as a person reads it, never rounded: `5 MiB`, `5000000 bytes`. */
export function formatUploadLimit(bytes: number): string {
  const mib = bytes / 2 ** 20;
  return Number.isInteger(mib) ? `${mib} MiB` : `${bytes} bytes`;
}
