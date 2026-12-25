import {
  importedPayeeFromColumn,
  importedPayeeFromDescription,
} from './imported-payee.js';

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
    expect(importedPayeeFromDescription(description)).toEqual(named(text));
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
    ['BONIFICO DISPOSTO DA ROSSI', 'ROSSI'],
    ['BONIFICO ISTANTANEO DA ROSSI', 'ROSSI'],
    ['BONIFICO ISTANTANEO DISPOSTO DA ROSSI', 'ROSSI'],
  ])('removes the longest prefix that fits: %s', (description, text) => {
    expect(importedPayeeFromDescription(description)).toEqual(named(text));
  });

  it('removes one prefix after another, as in a refund of a card payment', () => {
    expect(
      importedPayeeFromDescription('STORNO PAGAMENTO POS ZALANDO'),
    ).toEqual(named('ZALANDO'));
  });

  it('ignores the case of a prefix and keeps the case of the name', () => {
    expect(importedPayeeFromDescription('Pagamento Pos Bar Centrale')).toEqual(
      named('Bar Centrale'),
    );
  });

  it.each([
    // Whole words only, and only at the start.
    'PAGAMENTO POSTALE ROMA',
    'STORNOWAY HOTEL',
    'BAR PAGAMENTO POS',
    // A prefix the list does not know (D-92).
    'PAGAMENTO TRAMITE POS ESSELUNGA MILANO',
    // Numbers inside a word, and a card with no number.
    '7-ELEVEN H24',
    'CARTA CANTA',
    'NEGOZIO 24/7',
  ])('keeps %s as it is', (description) => {
    expect(importedPayeeFromDescription(description)).toEqual(
      named(description),
    );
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
      expect(importedPayeeFromDescription(description)).toEqual(named(text));
    },
  );

  it.each(['', '   ', 'PAGAMENTO POS', 'PAGAMENTO POS 1234 CARTA *5678 03/10'])(
    'gives no payee when nothing is left: %j',
    (description) => {
      expect(importedPayeeFromDescription(description)).toEqual(NONE);
    },
  );
});

describe('importedPayeeFromColumn', () => {
  it('RUL-3: keeps the column of the template', () => {
    expect(importedPayeeFromColumn('Esselunga Milano')).toEqual(
      named('Esselunga Milano'),
    );
  });

  it('removes the prefixes', () => {
    expect(
      importedPayeeFromColumn(
        'Bonifico Disposto A Favore Di Condominio Immaginario',
      ),
    ).toEqual(named('Condominio Immaginario'));
  });

  it.each(['Bar 2000', 'Coop 03/10', 'Coop Carta *5678'])(
    'keeps numbers, dates and cards: %s',
    (value) => {
      expect(importedPayeeFromColumn(value)).toEqual(named(value));
    },
  );

  it('gives no payee for an empty cell', () => {
    expect(importedPayeeFromColumn('  ')).toEqual(NONE);
  });
});

describe('the generic wordings of a bank', () => {
  const both = [importedPayeeFromDescription, importedPayeeFromColumn];

  it.each([
    'Pagamento Effettuato Su Pos Estero',
    'STORNO PAGAMENTO POS',
    'Investimento In Fondi Comuni',
    'stipendio o pensione',
    'Imposta Di Bollo Su Prodotti Finanziari',
    'Versamento Contanti Su Sportello Automatico',
    'Prelievo Sportello Banca Del Gruppo',
    'Canone Mensile Totale',
    'Canone Mensile Totale Ottobre 2026',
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
      expect(importedPayeeFromDescription(description)).toEqual({
        text,
        isGeneric: true,
      });
    },
  );

  it('are compared with the whole text of a payee column, numbers included', () => {
    expect(importedPayeeFromColumn('Stipendio O Pensione 1234')).toEqual(
      named('Stipendio O Pensione 1234'),
    );
  });

  it('are compared with the whole text, except the ones that go on', () => {
    for (const from of both) {
      expect(from('STIPENDIO O PENSIONE ACME').isGeneric).toBe(false);
      expect(from('CANONE MENSILE TOTALEGAZ').isGeneric).toBe(false);
    }
  });
});

it('takes a very long text in linear time', () => {
  const started = performance.now();
  importedPayeeFromDescription('PAGAMENTO POS '.repeat(50_000));
  importedPayeeFromDescription(' '.repeat(500_000) + 'x');
  importedPayeeFromDescription('1'.repeat(500_000) + 'x');
  expect(performance.now() - started).toBeLessThan(1000);
});
