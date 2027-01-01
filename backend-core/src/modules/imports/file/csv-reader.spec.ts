import { parseCsv } from 'hucre/csv';
import { cellText } from './bank-sheet.js';
import { csvRows } from './csv-reader.js';

/** Texts that a csv must quote, and texts that it need not. */
const TEXTS = [
  '',
  'plain',
  'a;b',
  'say "hi"',
  '"',
  'two\nlines',
  'two\r\nlines',
  'Caff\u00e8',
  '-86,19',
  "l'a",
];

const quoted = (text: string): string =>
  /[;"\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;

describe('the csv reader', () => {
  it.each(['\n', '\r\n'])(
    'reads a well-formed csv as hucre does, with rows ended by %j, and every line break as \\n',
    (end) => {
      // Every text beside every other: 100 rows, each with a cell that is not empty.
      const rows = TEXTS.flatMap((a) => TEXTS.map((b) => [a, b, 'x']));
      const csv = rows.map((row) => row.map(quoted).join(';')).join(end) + end;
      const ours = [...csvRows(csv, ';')].map(({ cells }) =>
        cells.map(cellText),
      );
      const withLineFeeds = (all: readonly (readonly unknown[])[]) =>
        all.map((row) =>
          row.map((value) =>
            typeof value === 'string' ? value.replaceAll('\r\n', '\n') : '',
          ),
        );
      expect(ours).toEqual(withLineFeeds(rows));
      expect(ours).toEqual(withLineFeeds(parseCsv(csv, { delimiter: ';' })));
    },
  );

  it('reads one row at a time: whoever takes the first ones never meets what follows', () => {
    const rows = csvRows('a;b\nc;d\n"never closed', ';');
    expect(rows.next().value).toMatchObject({ line: 1 });
    expect(rows.next().value).toMatchObject({ line: 2 });
    expect(() => rows.next()).toThrow('line 3');
  });
});
