/**
 * A text of a bank file as the import compares it: without the spaces around
 * it, and in NFC, so that an accent written as one character or as two gives
 * the same text. The case stays.
 */
export function normalizeCell(cell: string): string {
  return cell.trim().normalize('NFC');
}

/**
 * The cells of a header row as a template saves them and as the proposal
 * compares them (D-83): each normalised, without the empty ones at the end,
 * which a spreadsheet adds. A list and not a text joined by a delimiter, so
 * that the same header matches in a csv and in an xlsx, and a delimiter inside
 * a cell changes nothing.
 */
export function normalizeHeader(cells: readonly string[]): string[] {
  const normalized = cells.map(normalizeCell);
  return normalized.slice(0, normalized.findLastIndex((c) => c !== '') + 1);
}
