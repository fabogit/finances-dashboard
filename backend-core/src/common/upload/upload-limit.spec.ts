import { formatUploadLimit } from './upload-limit.js';

describe('formatUploadLimit', () => {
  it.each([
    [5 * 2 ** 20, '5 MiB'],
    [5_000_000, '5000000 bytes'],
    [2 ** 20 + 1, '1048577 bytes'],
  ])('should write %i as %s', (bytes, text) => {
    expect(formatUploadLimit(bytes)).toBe(text);
  });
});
