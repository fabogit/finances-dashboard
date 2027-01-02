import {
  BANK_TEXT_MAX_LENGTH,
  FILE_MAX_COLUMNS,
} from '../../import-templates/dto/import-template-fields.js';

/**
 * The characters of a row that the preview shows, all its cells together. The
 * texts that matter are in the original values, whole; without a limit here a
 * file within those of the reader would give an answer of hundreds of MiB.
 */
const ROW_MAX_LENGTH = 1000;

/** What stands for the end of a text that was cut. */
const CUT = '…';

/** The start of a text, never with half of a character at its end. */
const cut = (text: string, length: number): string =>
  text.length <= length
    ? text
    : text.slice(0, length).replace(/\p{Surrogate}$/u, '') + CUT;

/** The cells of a row, only to show it: whole up to ROW_MAX_LENGTH, then each with its share. */
export function shownCells(cells: readonly string[]): string[] {
  const shown = cells.slice(0, FILE_MAX_COLUMNS);
  const length = shown.reduce((total, cell) => total + cell.length, 0);
  if (length <= ROW_MAX_LENGTH) return shown;
  const share = Math.floor(ROW_MAX_LENGTH / shown.length);
  return shown.map((cell) => cut(cell, share));
}

/**
 * The header row of a file as a template can save it, or nothing when one of
 * its names or their number is over what a template takes: a header saved in
 * part would never be found in the file again.
 */
export const savableHeader = (header: readonly string[]): string[] =>
  header.length <= FILE_MAX_COLUMNS &&
  header.every((name) => name.length <= BANK_TEXT_MAX_LENGTH)
    ? [...header]
    : [];

/**
 * The cells of a row that can be the header row: a text that a template can
 * name is whole, and a longer one is cut so that it cannot be taken for a name.
 */
export const namedCells = (cells: readonly string[]): string[] =>
  cells
    .slice(0, FILE_MAX_COLUMNS)
    .map((cell) => cut(cell, BANK_TEXT_MAX_LENGTH));
