import { ImportColumns } from './import-columns.js';
import { layoutProblems, TemplateLayout } from './template-layout.js';

/** A template that works, on a file with a header row. */
const NAMED: TemplateLayout = {
  columns: {
    hasHeader: true,
    fields: { date: 'Date', description: 'Text', amount: 'Amount' },
  },
  header: ['Date', 'Text', 'Amount', 'Status', 'Product'],
  startRow: null,
  signConvention: 'SIGNED',
  bookedValue: null,
  dateFormat: 'DD/MM/YYYY',
};

/** A template that works, on a file without a header row. */
const POSITIONED: TemplateLayout = {
  ...NAMED,
  columns: {
    hasHeader: false,
    fields: { date: 1, description: 2, amount: 3 },
  },
  header: [],
  startRow: 1,
};

const named = (
  fields: Partial<Record<string, string>>,
  filter?: { column: string; value: string },
): { columns: ImportColumns } => ({
  columns: {
    hasHeader: true,
    fields: { date: 'Date', description: 'Text', ...fields },
    filter,
  },
});

const pathsOf = (layout: Partial<TemplateLayout>) =>
  layoutProblems(layout).map(({ path }) => path.join('.'));

describe('layoutProblems', () => {
  it.each<[string, Partial<TemplateLayout>]>([
    ['a header row', {}],
    ['no saved header', { header: [] }],
    [
      'two columns for the amount',
      {
        ...named({ in: 'In', out: 'Out' }),
        signConvention: 'IN_OUT',
        header: [],
      },
    ],
    ['a flipped sign', { signConvention: 'SIGNED_FLIPPED' }],
    [
      'a booking status and its value',
      {
        ...named({ amount: 'Amount', bookingStatus: 'Status' }),
        bookedValue: 'Booked',
      },
    ],
    [
      'the date and the time in one column',
      {
        ...named({ amount: 'Amount', time: 'Date' }),
        dateFormat: 'DD/MM/YYYY HH:mm',
      },
    ],
    [
      'a time in the date that no field asks for',
      { dateFormat: 'DD/MM/YYYY HH:mm' },
    ],
    [
      'a filter on a column that no field uses',
      named({ amount: 'Amount' }, { column: 'Product', value: 'Current' }),
    ],
    [
      'a filter on the column of a field',
      named({ amount: 'Amount' }, { column: 'Text', value: 'Current' }),
    ],
  ])('finds none in a template with %s', (_, change) => {
    expect(layoutProblems({ ...NAMED, ...change })).toEqual([]);
  });

  it('finds none in a template without a header row', () => {
    expect(layoutProblems(POSITIONED)).toEqual([]);
  });

  it.each<[string, Partial<TemplateLayout>, string[]]>([
    ['no amount with SIGNED', named({}), ['columns.fields.amount']],
    [
      'no amount with SIGNED_FLIPPED',
      { ...named({}), signConvention: 'SIGNED_FLIPPED' },
      ['columns.fields.amount'],
    ],
    [
      'an in and an out column with SIGNED',
      { ...named({ amount: 'Amount', in: 'In', out: 'Out' }), header: [] },
      ['columns.fields.in', 'columns.fields.out'],
    ],
    [
      'no out column with IN_OUT',
      { ...named({ in: 'In' }), signConvention: 'IN_OUT', header: [] },
      ['columns.fields.out'],
    ],
    [
      'an amount with IN_OUT',
      { signConvention: 'IN_OUT' },
      ['columns.fields.in', 'columns.fields.out', 'columns.fields.amount'],
    ],
    [
      'one column for two fields',
      named({ amount: 'Amount', payee: 'Text' }),
      ['columns.fields.payee'],
    ],
    [
      'the date in the column of the amount',
      named({ date: 'Amount', amount: 'Amount' }),
      ['columns.fields.amount'],
    ],
    ['a start row with a header row', { startRow: 2 }, ['startRow']],
    [
      'a booked value with no booking status column',
      { bookedValue: 'Booked' },
      ['bookedValue'],
    ],
    [
      'a booking status column with no booked value',
      named({ amount: 'Amount', bookingStatus: 'Status' }),
      ['bookedValue'],
    ],
    [
      'a time in the column of a date that has none',
      named({ amount: 'Amount', time: 'Date' }),
      ['dateFormat'],
    ],
    [
      'a time in a column of its own and in the date too',
      {
        ...named({ amount: 'Amount', time: 'Status' }),
        dateFormat: 'DD/MM/YYYY HH:mm',
      },
      ['dateFormat'],
    ],
    [
      'a column that the header does not have',
      named({ amount: 'Total' }),
      ['columns.fields.amount'],
    ],
    [
      'a column that the header has in another case',
      named({ amount: 'AMOUNT' }),
      ['columns.fields.amount'],
    ],
    [
      'a column that the header has twice',
      { header: ['Date', 'Text', 'Amount', 'Amount'] },
      ['columns.fields.amount'],
    ],
    [
      'a filter on a column that the header does not have',
      named({ amount: 'Amount' }, { column: 'Type', value: 'Current' }),
      ['columns.filter.column'],
    ],
  ])('names the field of %s', (_, change, paths) => {
    expect(pathsOf({ ...NAMED, ...change })).toEqual(paths);
  });

  it('names the start row that a file without a header row needs', () => {
    expect(pathsOf({ ...POSITIONED, startRow: null })).toEqual(['startRow']);
  });

  it('names the header saved for a file without a header row', () => {
    expect(pathsOf({ ...POSITIONED, header: ['Date'] })).toEqual(['header']);
  });

  it('never repeats a text of the user, which would reach the log', () => {
    const messages = [
      { ...NAMED, ...named({ amount: 'Secret', payee: 'Secret' }) },
      { ...NAMED, bookedValue: 'Secret' },
      { ...POSITIONED, header: ['Secret'] },
    ].flatMap((layout) => layoutProblems(layout).map((p) => p.message));
    expect(messages.length).toBeGreaterThan(3);
    expect(messages.join()).not.toContain('Secret');
  });

  it('says nothing of a rule whose parts are not all known', () => {
    expect(layoutProblems({ signConvention: 'IN_OUT' })).toEqual([]);
    expect(layoutProblems({ bookedValue: 'Booked' })).toEqual([]);
    expect(layoutProblems({ startRow: 3, header: ['Date'] })).toEqual([]);
    expect(layoutProblems(named({ amount: 'Amount' }))).toEqual([]);
  });

  it('still names a column used twice when only the columns are known', () => {
    expect(pathsOf(named({ amount: 'Text' }))).toEqual([
      'columns.fields.amount',
    ]);
  });
});
