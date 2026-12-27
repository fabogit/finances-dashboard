/**
 * The bank's text for who was paid, before the rules rename it
 * (`Transaction.importedPayee`, D-22).
 */
export interface ImportedPayee {
  /** Null when nothing is left after the cleanup. */
  text: string | null;
  /**
   * Whether the text is a wording of the bank that names nobody, such as
   * "Stipendio O Pensione": the rules read it like any other, but no new
   * payee is proposed from it.
   */
  isGeneric: boolean;
}

/**
 * What the bank of an import template writes in its texts (D-158). The core
 * knows the wordings of no bank: a file without a template has empty lists.
 * Entries are plain text, compared by whole words, ignoring case and spaces.
 */
export interface PayeeCleanupLists {
  /** What comes before the name of the counterpart, such as "PAGAMENTO POS". */
  prefixes: readonly string[];
  /** Whole texts that name nobody, such as "Stipendio O Pensione". */
  genericTexts: readonly string[];
}

const wordsOf = (text: string): string[] =>
  text.split(/\s+/).filter((word) => word !== '');

/** "03/10" or "03/10/2026": the form counts, not whether the day exists. */
const DATE = /^\d{2}\/\d{2}(?:\/\d{4})?$/;

/** A number that stands alone: a terminal, a branch, an operation. */
const NUMBER = /^\d+$/;

/** The word the bank writes before the number of a card, in lower case. */
const CARD_WORD = 'carta';

/** The number of a card, "*5678", after CARD_WORD. */
const CARD_NUMBER = /^\*+\d+$/;

/**
 * The imported payee of a row whose template maps no payee column, from its
 * description (rules-payees.md § Imported payee): prefixes, card numbers,
 * dates and standalone numbers removed, spaces collapsed. A number that is
 * part of a name goes too: "BAR 2000" becomes "BAR". A generic wording is
 * recognised with or without its numbers. Its time grows in proportion to the
 * text.
 */
export function importedPayeeFromDescription(
  description: string,
  lists: PayeeCleanupLists,
): ImportedPayee {
  return importedPayeeFrom(description, lists, withoutNumbers);
}

/**
 * The imported payee of a row whose template maps a payee column (RUL-3):
 * only the prefixes are removed, because the bank already took the name out
 * of the description, and a number in it belongs to the name ("Bar 2000").
 */
export function importedPayeeFromColumn(
  value: string,
  lists: PayeeCleanupLists,
): ImportedPayee {
  return importedPayeeFrom(value, lists, (words) => words);
}

function importedPayeeFrom(
  raw: string,
  { prefixes, genericTexts }: PayeeCleanupLists,
  clean: (words: string[]) => string[],
): ImportedPayee {
  const words = wordsOf(raw);
  const generic = new Set(genericTexts.map(textKey));
  // Both before the prefixes go: "STORNO PAGAMENTO POS 1234" is made of them.
  for (const candidate of [words, clean(words)]) {
    const text = candidate.join(' ');
    if (text !== '' && generic.has(textKey(text))) {
      return { text, isGeneric: true };
    }
  }
  const text = clean(withoutPrefixes(words, prefixes)).join(' ');
  return { text: text === '' ? null : text, isGeneric: false };
}

/** What two texts have in common when only case and spaces tell them apart: two wordings with one key do the same (D-158). */
export const textKey = (text: string): string =>
  wordsOf(text.toLowerCase()).join(' ');

/**
 * The longest prefix goes first: with "ADDEBITO DIRETTO" alone, "ADDEBITO
 * DIRETTO DISPOSTO A FAVORE DI X" would keep half of its own. One can follow
 * another: "STORNO PAGAMENTO POS ZALANDO".
 */
function withoutPrefixes(
  words: string[],
  prefixes: readonly string[],
): string[] {
  const longestFirst = prefixes
    .map((prefix) => wordsOf(prefix.toLowerCase()))
    // An empty one would fit forever.
    .filter((prefix) => prefix.length > 0)
    .sort((a, b) => b.length - a.length);
  let from = 0;
  for (;;) {
    const prefix = longestFirst.find((p) => hasWordsAt(words, p, from));
    if (!prefix) return words.slice(from);
    from += prefix.length;
  }
}

function withoutNumbers(words: string[]): string[] {
  const isCard = (i: number) =>
    words[i]?.toLowerCase() === CARD_WORD &&
    CARD_NUMBER.test(words[i + 1] ?? '');
  return words.filter(
    (word, i) =>
      !DATE.test(word) && !NUMBER.test(word) && !isCard(i) && !isCard(i - 1),
  );
}

/** Whether the words of `start`, in lower case, are in `words` at `from`. */
function hasWordsAt(words: string[], start: string[], from: number): boolean {
  return start.every((word, i) => words[from + i]?.toLowerCase() === word);
}
