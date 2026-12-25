import {
  importedPayeeFromColumn,
  importedPayeeFromDescription,
  PayeeCleanupLists,
} from './imported-payee.js';

/** The lists of a template, with wordings of real Italian exports. */
const LISTS: PayeeCleanupLists = {
  // Not in order of length: the function takes the longest that fits.
  prefixes: [
    'PAGAMENTO POS',
    'ADDEBITO SDD',
    'ADDEBITO DIRETTO',
    'ADDEBITO DIRETTO DISPOSTO A FAVORE DI',
    'ACCREDITO STIPENDIO',
    'BONIFICO A FAVORE DI',
    'BONIFICO DISPOSTO A FAVORE DI',
    'STORNO',
  ],
  genericTexts: [
    'PAGAMENTO EFFETTUATO SU POS ESTERO',
    'STORNO PAGAMENTO POS',
    'Stipendio O Pensione',
    'CANONE MENSILE TOTALE',
  ],
};

/** The lists of a new template, or of a file without one. */
const NO_LISTS: PayeeCleanupLists = { prefixes: [], genericTexts: [] };

const fromDescription = (text: string, lists = LISTS) =>
  importedPayeeFromDescription(text, lists);
const fromColumn = (text: string, lists = LISTS) =>
  importedPayeeFromColumn(text, lists);

/** A text with a counterpart in it. */
const named = (text: string) => ({ text, isGeneric: false });
const NONE = { text: null, isGeneric: false };

describe('importedPayeeFromDescription (rules-payees.md § Imported payee)', () => {
  it.each([
    [
      'PAGAMENTO POS ESSELUNGA MILANO 1234 CARTA *5678 03/10',
      'ESSELUNGA MILANO',
    ],
    [
      'PAGAMENTO POS ESSELUNGA VIA FARINI 0099 CARTA *5678 17/10',
      'ESSELUNGA VIA FARINI',
    ],
    ['ADDEBITO SDD NETFLIX.COM', 'NETFLIX.COM'],
  ])('RUL-1: %s becomes %s', (description, text) => {
    expect(fromDescription(description)).toEqual(named(text));
  });

  it.each([
    ['PAGAMENTO POS KIOSK', 'KIOSK'],
    ['ADDEBITO SDD ENEL', 'ENEL'],
    ['BONIFICO A FAVORE DI ROSSI', 'ROSSI'],
    ['ADDEBITO DIRETTO TIM', 'TIM'],
    ['ACCREDITO STIPENDIO ACME SRL', 'ACME SRL'],
    ['STORNO ZALANDO', 'ZALANDO'],
    ['ADDEBITO DIRETTO DISPOSTO A FAVORE DI TIM', 'TIM'],
    ['BONIFICO DISPOSTO A FAVORE DI ROSSI', 'ROSSI'],
  ])('removes the longest prefix that fits: %s', (description, text) => {
    expect(fromDescription(description)).toEqual(named(text));
  });

  it('removes one prefix after another, as in a refund of a card payment', () => {
    expect(fromDescription('STORNO PAGAMENTO POS ZALANDO')).toEqual(
      named('ZALANDO'),
    );
  });

  it('ignores the case of a prefix and keeps the case of the name', () => {
    expect(fromDescription('Pagamento Pos Bar Centrale')).toEqual(
      named('Bar Centrale'),
    );
  });

  it.each([
    // Whole words only, and only at the start.
    'PAGAMENTO POSTALE ROMA',
    'STORNOWAY HOTEL',
    'BAR PAGAMENTO POS',
    // A prefix the template does not have.
    'PAGAMENTO TRAMITE POS ESSELUNGA MILANO',
    // Numbers inside a word, and a card with no number.
    '7-ELEVEN H24',
    'CARTA CANTA',
    'NEGOZIO 24/7',
  ])('keeps %s as it is', (description) => {
    expect(fromDescription(description)).toEqual(named(description));
  });

  it.each([
    ['BAR 2000', 'BAR'],
    ['COOP 03/10/2026 ROMA', 'COOP ROMA'],
    ['COOP 31/02', 'COOP'],
    ['Coop Carta *5678', 'Coop'],
    ['COOP CARTA ****5678 ROMA', 'COOP ROMA'],
    ['  COOP \t  ROMA\u00a0 ', 'COOP ROMA'],
  ])(
    'removes numbers, dates, cards and spaces: %j becomes %j',
    (description, text) => {
      expect(fromDescription(description)).toEqual(named(text));
    },
  );

  it.each(['', '   ', 'PAGAMENTO POS', 'PAGAMENTO POS 1234 CARTA *5678 03/10'])(
    'gives no payee when nothing is left: %j',
    (description) => {
      expect(fromDescription(description)).toEqual(NONE);
    },
  );
});

describe('importedPayeeFromColumn', () => {
  it('RUL-3: keeps the column of the template', () => {
    expect(fromColumn('Esselunga Milano')).toEqual(named('Esselunga Milano'));
  });

  it('removes the prefixes', () => {
    expect(
      fromColumn('Bonifico Disposto A Favore Di Condominio Immaginario'),
    ).toEqual(named('Condominio Immaginario'));
  });

  it.each(['Bar 2000', 'Coop 03/10', 'Coop Carta *5678'])(
    'keeps numbers, dates and cards: %s',
    (value) => {
      expect(fromColumn(value)).toEqual(named(value));
    },
  );

  it('gives no payee for an empty cell', () => {
    expect(fromColumn('  ')).toEqual(NONE);
  });
});

describe('the generic wordings of a template', () => {
  const both = [fromDescription, fromColumn];

  it.each([
    'Pagamento Effettuato Su Pos Estero',
    'STORNO PAGAMENTO POS',
    'stipendio o pensione',
    'Canone Mensile Totale',
  ])('are kept whole and marked: %s', (text) => {
    for (const from of both) {
      expect(from(text)).toEqual({ text, isGeneric: true });
    }
  });

  it.each([
    [
      'PAGAMENTO EFFETTUATO SU POS ESTERO 1234 CARTA *5678 03/10',
      'PAGAMENTO EFFETTUATO SU POS ESTERO',
    ],
    // Compared before the prefixes go, which would leave nothing of it.
    ['STORNO PAGAMENTO POS 1234 CARTA *5678', 'STORNO PAGAMENTO POS'],
  ])(
    'are recognised in a description without its numbers, dates and cards: %s',
    (description, text) => {
      expect(fromDescription(description)).toEqual({
        text,
        isGeneric: true,
      });
    },
  );

  it('are compared with the whole text of a payee column, numbers included', () => {
    expect(fromColumn('Stipendio O Pensione 1234')).toEqual(
      named('Stipendio O Pensione 1234'),
    );
  });

  it('are never compared with the start of a text', () => {
    for (const from of both) {
      expect(from('STIPENDIO O PENSIONE ACME').isGeneric).toBe(false);
      expect(from('CANONE MENSILE TOTALE OTTOBRE').isGeneric).toBe(false);
    }
  });
});

describe('the lists of the template (D-158)', () => {
  it('empty, leave the cleanup that holds for every bank', () => {
    expect(
      fromDescription(
        'PAGAMENTO POS ESSELUNGA MILANO 1234 CARTA *5678 03/10',
        NO_LISTS,
      ),
    ).toEqual(named('PAGAMENTO POS ESSELUNGA MILANO'));
    expect(fromDescription('Stipendio O Pensione', NO_LISTS)).toEqual(
      named('Stipendio O Pensione'),
    );
    expect(fromColumn('  Bar  2000 ', NO_LISTS)).toEqual(named('Bar 2000'));
  });

  it('are the only ones that count: another bank has its own', () => {
    const lists = { prefixes: ['CARD PAYMENT'], genericTexts: ['SALARY'] };
    expect(fromDescription('CARD PAYMENT TESCO 1234', lists)).toEqual(
      named('TESCO'),
    );
    expect(fromDescription('Salary', lists).isGeneric).toBe(true);
    expect(fromDescription('PAGAMENTO POS COOP', lists)).toEqual(
      named('PAGAMENTO POS COOP'),
    );
  });

  it('are read ignoring case and spaces', () => {
    const lists = {
      prefixes: ['  pagamento   pos '],
      genericTexts: [' stipendio  o pensione '],
    };
    expect(fromDescription('PAGAMENTO POS COOP', lists)).toEqual(named('COOP'));
    expect(fromColumn('Stipendio O Pensione', lists).isGeneric).toBe(true);
  });

  it('may hold an empty entry, which matches nothing', () => {
    const lists = { prefixes: ['', '  '], genericTexts: ['', '  '] };
    expect(fromDescription('COOP', lists)).toEqual(named('COOP'));
    expect(fromDescription('1234', lists)).toEqual(NONE);
    expect(fromColumn('', lists)).toEqual(NONE);
  });
});

it('takes a very long text in linear time', () => {
  const started = performance.now();
  fromDescription('PAGAMENTO POS '.repeat(50_000));
  fromDescription(' '.repeat(500_000) + 'x');
  fromDescription('1'.repeat(500_000) + 'x');
  expect(performance.now() - started).toBeLessThan(1000);
});
