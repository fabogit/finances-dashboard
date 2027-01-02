import {
  exampleBytes,
  candidateOf,
} from '../../../../test/support/bank-files.js';
import { testId } from '../../../../test/support/ids.js';
import { xlsx } from '../../../../test/support/xlsx.js';
import { BankFileError } from '../file/bank-file.errors.js';
import type { PreviewTemplate } from './preview-template.js';
import {
  readWithTemplate,
  type SavedTemplate,
  type TemplateSources,
} from './template-choice.js';

const bytes = (...lines: string[]) => Buffer.from(lines.join('\n'));
const HEADER = ['Date', 'Text', 'Amount'];

const mapping = (change: Partial<PreviewTemplate> = {}): PreviewTemplate => ({
  columns: {
    hasHeader: true,
    fields: { date: 'Date', description: 'Text', amount: 'Amount' },
  },
  startRow: null,
  delimiter: ';',
  dateFormat: 'DD/MM/YYYY',
  decimalSeparator: ',',
  signConvention: 'SIGNED',
  bookedValue: null,
  payeePrefixes: [],
  genericTexts: [],
  categoryMappings: [],
  ...change,
});
const saved = (
  name: string,
  change: Partial<SavedTemplate> = {},
): SavedTemplate => ({
  id: testId(name),
  name,
  header: HEADER,
  ...mapping(),
  ...change,
});
const OTHER_COLUMNS = {
  hasHeader: true,
  fields: { date: 'Giorno', description: 'Text', amount: 'Amount' },
} as const;
const other = (name: string, change: Partial<SavedTemplate> = {}) =>
  saved(name, {
    columns: OTHER_COLUMNS,
    header: ['Giorno', 'Text', 'Amount'],
    ...change,
  });

const FILE = bytes('Date;Text;Amount', '03/10/2026;BAR;-1,20');

const reading = (file: Uint8Array, sources: Partial<TemplateSources>) =>
  readWithTemplate(file, {
    given: null,
    accountDefault: null,
    saved: [],
    ...sources,
  });
/** The choice, and the template it is about. */
const choice = async (file: Uint8Array, sources: Partial<TemplateSources>) => {
  const { choice, template, read, candidates, skippedDefault } = await reading(
    file,
    sources,
  );
  return {
    choice,
    name: template?.name ?? null,
    rows: read?.result.rows.length ?? null,
    candidates: candidates.map(({ name }) => name),
    skippedDefault,
  };
};
const errorOf = async (promise: Promise<unknown>): Promise<string> => {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(error instanceof BankFileError)) throw new Error('not a file error');
  return error.code;
};

const APPLIED = { rows: 1, candidates: [], skippedDefault: null };
const NOT_APPLIED = { choice: 'NONE', name: null, rows: null };

describe('readWithTemplate: which template reads a file (D-15, D-43, D-83)', () => {
  const everyday = saved('Everyday bank');

  it('the mapping made by hand, before any template', async () => {
    const sources = { accountDefault: everyday, saved: [everyday] };
    expect(
      await choice(FILE, {
        ...sources,
        given: { mapping: mapping(), template: null },
      }),
    ).toEqual({ ...APPLIED, choice: 'MAPPING', name: null });
  });

  it('IMP-4: the chosen one, then the default of the account', async () => {
    const card = saved('Card', { signConvention: 'SIGNED_FLIPPED' });
    const sources = { accountDefault: card, saved: [card, everyday] };
    expect(
      await choice(FILE, {
        ...sources,
        given: { mapping: null, template: everyday },
      }),
    ).toEqual({ ...APPLIED, choice: 'CHOSEN', name: 'Everyday bank' });
    expect(await choice(FILE, sources)).toEqual({
      ...APPLIED,
      choice: 'ACCOUNT_DEFAULT',
      name: 'Card',
    });
    const { read } = await reading(FILE, sources);
    expect(read?.result.rows.map(candidateOf)).toMatchObject([{ amount: 120 }]);
  });

  it.each([
    [
      'a mapping',
      { mapping: mapping({ columns: OTHER_COLUMNS }), template: null },
    ],
    ['a chosen template', { mapping: null, template: other('Other') }],
  ])('%s that cannot read the file is an error', async (_, given) => {
    expect(await errorOf(reading(FILE, { given, saved: [everyday] }))).toBe(
      'COLUMNS_NOT_FOUND',
    );
  });

  it('IMP-16: otherwise the only one whose saved header is in the file', async () => {
    const templates = [
      other('Other'),
      everyday,
      saved('No header', { header: [] }),
    ];
    expect(await choice(FILE, { saved: templates })).toEqual({
      ...APPLIED,
      choice: 'HEADER_MATCH',
      name: 'Everyday bank',
    });
    const wider = bytes('Date;Text;Amount;Notes', '03/10/2026;BAR;-1,20;');
    expect(await choice(wider, { saved: templates })).toEqual({
      ...NOT_APPLIED,
      candidates: [],
      skippedDefault: null,
    });
  });

  it('IMP-16: none of two with the same header, and both are listed', async () => {
    const flipped = saved('Flipped', { signConvention: 'SIGNED_FLIPPED' });
    expect(
      await choice(FILE, { saved: [everyday, flipped, other('Other')] }),
    ).toEqual({
      ...NOT_APPLIED,
      candidates: ['Everyday bank', 'Flipped'],
      skippedDefault: null,
    });
  });

  it('finds a header as long as a template can save, among longer rows', async () => {
    const header = Array.from({ length: 100 }, (_, i) =>
      `Column ${i}`.padEnd(100, 'n'),
    );
    const row = (cells: string[]) => cells.join(';');
    const file = bytes(
      row(['n'.repeat(101), 'x']),
      row(Array<string>(101).fill('x')),
      `${row(header)};;`,
    );
    const columns = {
      hasHeader: true,
      fields: { date: header[0], description: header[1], amount: header[2] },
    } as const;
    expect(
      await choice(file, { saved: [saved('Widest', { header, columns })] }),
    ).toMatchObject({ choice: 'HEADER_MATCH', name: 'Widest' });
  });

  it('looks for the header of a csv with the delimiter of each template', async () => {
    const comma = saved('Comma', { delimiter: ',', decimalSeparator: '.' });
    const none = saved('For an xlsx', { delimiter: null });
    const templates = [comma, none, everyday];
    expect(await choice(FILE, { saved: templates })).toMatchObject({
      choice: 'HEADER_MATCH',
      name: 'Everyday bank',
    });
    expect(
      await choice(bytes('Date,Text,Amount', '03/10/2026,BAR,-1.20'), {
        saved: templates,
      }),
    ).toMatchObject({ choice: 'HEADER_MATCH', name: 'Comma' });
    expect(await choice(FILE, { saved: [none] })).toMatchObject(NOT_APPLIED);
  });

  it('does not look at the delimiter for an xlsx', async () => {
    const book = xlsx({
      sheets: [{ rows: [['Conto 1234'], HEADER, ['03/10/2026', 'BAR', -1.2]] }],
    });
    expect(await choice(book, { saved: [everyday] })).toEqual({
      ...APPLIED,
      choice: 'HEADER_MATCH',
      name: 'Everyday bank',
    });
  });

  it('skips a delimiter that cannot read the first rows', async () => {
    // With the comma, the last cell is a quote that never closes.
    const quote = bytes('Date;Text;Amount', '03/10/2026;BAR,"DA GINO;-1,20');
    const comma = saved('Comma', { delimiter: ',' });
    expect(await choice(quote, { saved: [comma, everyday] })).toMatchObject({
      choice: 'HEADER_MATCH',
      name: 'Everyday bank',
    });
  });

  describe('a default that cannot read the file', () => {
    it.each<[string, SavedTemplate]>([
      ['COLUMNS_NOT_FOUND', other('Default')],
      ['DELIMITER_MISSING', saved('Default', { delimiter: null })],
      [
        'COLUMN_OUT_OF_RANGE',
        saved('Default', {
          header: [],
          startRow: 1,
          columns: {
            hasHeader: false,
            fields: { date: 1, description: 2, amount: 9 },
          },
        }),
      ],
    ])('for %s gives way to the header, and says why', async (code, wrong) => {
      expect(
        await choice(FILE, { accountDefault: wrong, saved: [wrong, everyday] }),
      ).toEqual({
        ...APPLIED,
        choice: 'HEADER_MATCH',
        name: 'Everyday bank',
        skippedDefault: code,
      });
    });

    it('for a repeated column gives way to the mapping by hand', async () => {
      const twice = bytes('Date;Text;Amount;Text', '03/10/2026;BAR;-1,20;');
      expect(
        await choice(twice, { accountDefault: everyday, saved: [everyday] }),
      ).toEqual({
        ...NOT_APPLIED,
        candidates: [],
        skippedDefault: 'COLUMN_REPEATED',
      });
    });

    it('for a quote that only its delimiter sees gives way too', async () => {
      const quote = bytes('Date;Text;Amount', '03/10/2026;BAR,"DA GINO;-1,20');
      const comma = saved('Comma', { delimiter: ',' });
      expect(
        await choice(quote, {
          accountDefault: comma,
          saved: [comma, everyday],
        }),
      ).toMatchObject({
        choice: 'HEADER_MATCH',
        skippedDefault: 'QUOTE_NOT_CLOSED',
      });
    });

    it.each([
      ['EMPTY_FILE', bytes('')],
      ['NOT_XLSX_NOR_UTF8', Buffer.from([0xff, 0xfe, 0x41])],
      ['TOO_MANY_ROWS', bytes('Date;Text;Amount', '\n'.repeat(10_001))],
    ])('for %s is the error of the file', async (code, file) => {
      const sources = { accountDefault: everyday, saved: [everyday] };
      expect(await errorOf(reading(file, sources))).toBe(code);
    });
  });
});

describe('readWithTemplate: what to map by hand from, when no template reads the file', () => {
  const samples = async (file: Uint8Array) => (await reading(file, {})).samples;

  it('the rows of a csv, once for each delimiter that gives two columns', async () => {
    const file = bytes(
      'Conto 1234',
      'Date;Text;Amount',
      '',
      '03/10/2026;BAR;-1,20',
    );
    expect(await samples(file)).toEqual([
      {
        delimiter: ',',
        rows: [
          { line: 1, cells: ['Conto 1234'] },
          { line: 2, cells: ['Date;Text;Amount'] },
          { line: 3, cells: [] },
          { line: 4, cells: ['03/10/2026;BAR;-1', '20'] },
        ],
      },
      {
        delimiter: ';',
        rows: [
          { line: 1, cells: ['Conto 1234'] },
          { line: 2, cells: ['Date', 'Text', 'Amount'] },
          { line: 3, cells: [] },
          { line: 4, cells: ['03/10/2026', 'BAR', '-1,20'] },
        ],
      },
    ]);
  });

  it('the rows of an xlsx, once, at most 50', async () => {
    const [sample, ...others] = await samples(
      xlsx({
        sheets: [{ rows: Array.from({ length: 60 }, (_, i) => [i, 'x']) }],
      }),
    );
    expect(others).toEqual([]);
    expect(sample.delimiter).toBeNull();
    expect(sample.rows).toHaveLength(50);
    expect(sample.rows[49]).toEqual({ line: 50, cells: ['49', 'x'] });
  });

  it('nothing when a template reads the file', async () => {
    const everyday = saved('Everyday bank');
    expect((await reading(FILE, { saved: [everyday] })).samples).toEqual([]);
  });

  it('nothing for a text with one column, whatever the delimiter', async () => {
    const text = bytes('Dear customer', 'hello');
    expect(await samples(text)).toEqual([]);
    // With a default, why it could not read it says more than no table.
    expect(
      await errorOf(reading(text, { accountDefault: saved('Default') })),
    ).toBe('COLUMNS_NOT_FOUND');
  });

  it('the error, when no delimiter reads the first rows', async () => {
    const broken = bytes('"Date;Text;Amount', '03/10/2026;BAR;-1,20');
    expect(await errorOf(samples(broken))).toBe('QUOTE_NOT_CLOSED');
    // The reason the default could not read it, when there is one.
    expect(
      await errorOf(
        reading(broken, {
          accountDefault: saved('Default', { delimiter: null }),
        }),
      ),
    ).toBe('DELIMITER_MISSING');
  });

  it('says whether another sheet has data, which no template has read yet', async () => {
    const { hasMoreSheets, type } = await reading(
      exampleBytes('header-on-row-18.xlsx'),
      {},
    );
    expect({ hasMoreSheets, type }).toEqual({
      hasMoreSheets: false,
      type: 'XLSX',
    });
    const two = xlsx({ sheets: [{ rows: [['a', 'b']] }, { rows: [['c']] }] });
    expect((await reading(two, {})).hasMoreSheets).toBe(true);
  });

  // Two files read together would take twice the memory (D-172): a reader that
  // waits, for instance to inflate in another thread, would let one more in.
  it('reads and maps a file before anything else runs', async () => {
    const columns = {
      hasHeader: true,
      fields: { date: 'Data', description: 'Operazione', amount: 'Importo' },
    } as const;
    const fits = mapping({ columns, delimiter: null });
    for (const [file, mapped] of [
      [exampleBytes('header-on-row-18.xlsx'), fits],
      [FILE, mapping()],
    ] as const) {
      let turns = 0;
      const count = setImmediate(() => (turns += 1));
      const { read } = await reading(file, {
        given: { mapping: mapped, template: null },
        accountDefault: null,
      });
      expect(read?.result.rows.length).toBeGreaterThan(0);
      expect(turns).toBe(0);
      clearImmediate(count);
    }
  });
});
