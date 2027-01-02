import {
  IMPORT_MAX_ROWS_PLACEHOLDER,
  IMPORT_MAX_TEXT_PLACEHOLDER,
  importLimits,
  originalBytes,
  writeImportLimits,
} from './import-limits.js';

const MIB = 2 ** 20;

describe('importLimits (#191)', () => {
  it.each([
    [1, 300, 314_572],
    [5, 1500, 1_572_864],
    [10, 3000, 3_145_728],
    [20, 6000, 6_291_456],
  ])(
    'with %i MiB for a file, takes %i rows and %i bytes of texts',
    (mib, maxRows, maxOriginalBytes) => {
      expect(importLimits(mib * MIB)).toEqual({ maxRows, maxOriginalBytes });
    },
  );

  it('stops at 10,000 rows, and the texts stop with them', () => {
    const highest = { maxRows: 10_000, maxOriginalBytes: 10 * MIB };
    expect(importLimits(34 * MIB)).toEqual(highest);
    expect(importLimits(50 * MIB)).toEqual(highest);
    expect(importLimits(33 * MIB).maxRows).toBe(9900);
  });
});

describe('originalBytes', () => {
  it('measures the values as the JSON of the confirmation sends them, in UTF-8', () => {
    // {"description":"è"}: 19 characters, one of them of two bytes.
    expect(originalBytes({ description: 'è' })).toBe(20);
  });
});

describe('writeImportLimits', () => {
  it('writes the limits in force in the texts of Swagger', () => {
    const text = `${IMPORT_MAX_ROWS_PLACEHOLDER} rows, ${IMPORT_MAX_TEXT_PLACEHOLDER}; ${IMPORT_MAX_ROWS_PLACEHOLDER}`;
    expect(writeImportLimits(text, 5 * MIB)).toBe('1500 rows, 1.5 MiB; 1500');
    expect(writeImportLimits(text, 50 * MIB)).toBe('10000 rows, 10 MiB; 10000');
    for (const [mib, written] of [
      [1, '300 rows, 0.3 MiB; 300'],
      [2, '600 rows, 0.6 MiB; 600'],
      [7, '2100 rows, 2.1 MiB; 2100'],
      [33, '9900 rows, 9.9 MiB; 9900'],
    ] as const) {
      expect(writeImportLimits(text, mib * MIB)).toBe(written);
    }
    // Rounded down: a limit that promises more than it takes is wrong.
    expect(writeImportLimits(text, 7.33 * MIB)).toBe(
      '2199 rows, 2.1 MiB; 2199',
    );
  });
});
