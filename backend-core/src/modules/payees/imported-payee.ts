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

/** A text as the words the lists below are compared with. */
const wordsOf = (text: string): string[] =>
  text.split(/\s+/).filter((word) => word !== '');

const lowerWordsOf = (text: string): string[] => wordsOf(text.toLowerCase());

/**
 * What a bank writes before the name of the counterpart: one fixed list, the
 * same for every bank (D-92), from the wordings of real exports. The longest
 * come first, whatever the order here: with "ADDEBITO DIRETTO" alone,
 * "ADDEBITO DIRETTO DISPOSTO A FAVORE DI X" would keep half of its prefix.
 */
const PREFIXES = [
  'PAGAMENTO POS',
  'ADDEBITO SDD',
  'ADDEBITO DIRETTO',
  'ADDEBITO DIRETTO DISPOSTO A FAVORE DI',
  'ACCREDITO STIPENDIO',
  'BONIFICO A FAVORE DI',
  'BONIFICO DISPOSTO A FAVORE DI',
  'BONIFICO DISPOSTO DA',
  'BONIFICO ISTANTANEO DA',
  'BONIFICO ISTANTANEO DISPOSTO DA',
  'STORNO',
]
  .map(lowerWordsOf)
  .sort((a, b) => b.length - a.length);

/** Wordings of a bank that are the whole text and name nobody. */
const GENERIC_TEXTS = new Set(
  [
    'PAGAMENTO EFFETTUATO SU POS ESTERO',
    'STORNO PAGAMENTO POS',
    'INVESTIMENTO IN FONDI COMUNI',
    'STIPENDIO O PENSIONE',
    'IMPOSTA DI BOLLO SU PRODOTTI FINANZIARI',
    'VERSAMENTO CONTANTI SU SPORTELLO AUTOMATICO',
    'PRELIEVO SPORTELLO BANCA DEL GRUPPO',
  ].map((text) => text.toLowerCase()),
);

/** A generic wording the bank completes, with a period for example. */
const GENERIC_START = lowerWordsOf('CANONE MENSILE TOTALE');

/** "03/10" or "03/10/2026": the form counts, not whether the day exists. */
const DATE = /^\d{2}\/\d{2}(?:\/\d{4})?$/;

/** A number that stands alone: a terminal, a branch, an operation. */
const NUMBER = /^\d+$/;

/** The number of a card, "*5678", after the word "CARTA". */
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
): ImportedPayee {
  return importedPayeeFrom(description, withoutNumbers);
}

/**
 * The imported payee of a row whose template maps a payee column (RUL-3):
 * only the prefixes are removed, because the bank already took the name out
 * of the description, and a number in it belongs to the name ("Bar 2000").
 */
export function importedPayeeFromColumn(value: string): ImportedPayee {
  return importedPayeeFrom(value, (words) => words);
}

function importedPayeeFrom(
  raw: string,
  clean: (words: string[]) => string[],
): ImportedPayee {
  const words = wordsOf(raw);
  // Both before the prefixes go: "STORNO PAGAMENTO POS 1234" is made of them.
  for (const candidate of [words, clean(words)]) {
    if (isGeneric(candidate)) {
      return { text: candidate.join(' '), isGeneric: true };
    }
  }
  const text = clean(withoutPrefixes(words)).join(' ');
  return { text: text === '' ? null : text, isGeneric: false };
}

function isGeneric(words: string[]): boolean {
  return (
    GENERIC_TEXTS.has(words.join(' ').toLowerCase()) ||
    startsWith(words, GENERIC_START, 0)
  );
}

/** One prefix can follow another: "STORNO PAGAMENTO POS ZALANDO". */
function withoutPrefixes(words: string[]): string[] {
  let from = 0;
  for (;;) {
    const prefix = PREFIXES.find((p) => startsWith(words, p, from));
    if (!prefix) return words.slice(from);
    from += prefix.length;
  }
}

function withoutNumbers(words: string[]): string[] {
  const isCard = (i: number) =>
    words[i]?.toLowerCase() === 'carta' && CARD_NUMBER.test(words[i + 1] ?? '');
  return words.filter(
    (word, i) =>
      !DATE.test(word) && !NUMBER.test(word) && !isCard(i) && !isCard(i - 1),
  );
}

/** Whether the words of `start`, in lower case, are in `words` at `from`. */
function startsWith(words: string[], start: string[], from: number): boolean {
  return start.every((word, i) => words[from + i]?.toLowerCase() === word);
}
