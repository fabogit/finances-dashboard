/*
 * The limits of a bank file while it is read. The parser stops at a limit and
 * refuses the whole file: it never gives a part of the rows (import.md §
 * Limits, D-169). #191 sets the most rows of an import, which is lower.
 */

/**
 * The most bytes of an xlsx once decompressed, all its parts together, and the
 * most characters of the texts of its cells, where one text of the file can be
 * that of every cell: 10 MiB. A file of 5,000 rows and 20 columns, with a text
 * of 300 characters in each row, has 7. The slowest file tried within it keeps
 * the core busy for three seconds, and the largest takes 700 MiB of memory.
 */
export const MAX_DECOMPRESSED_BYTES = 10 * 1024 * 1024;

/** The most rows of a file, the empty ones included: years of a statement. */
export const MAX_FILE_ROWS = 10_000;

/** The most cells of a file: MAX_FILE_ROWS rows of 25 columns. */
export const MAX_FILE_CELLS = 250_000;

/**
 * The first rows where the header row is looked for, the same 50 in which the
 * data of a file without one can start (START_ROW_MAX): the lines that a bank
 * writes above it are fewer than 20 in the files seen.
 */
export const HEADER_SEARCH_ROWS = 50;

/**
 * The longest description or payee of the bank. A text over its maximum is an
 * error of its row and is never cut: two texts with the same start would
 * become one, and the exact hash would take two transactions for the same.
 */
export const IMPORTED_TEXT_MAX_LENGTH = 1000;
