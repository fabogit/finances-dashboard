import { testId } from '../../../../test/support/ids.js';
import { createImportTemplateSchema } from './create-import-template.dto.js';
import { updateImportTemplateSchema } from './update-import-template.dto.js';

const NAMED = {
  hasHeader: true,
  fields: { date: 'Date', description: 'Text', amount: 'Amount' },
};
const POSITIONED = {
  hasHeader: false,
  fields: { date: 1, description: 2, amount: 3 },
};
const template = (change: object = {}) => ({
  name: 'Everyday bank',
  columns: NAMED,
  dateFormat: 'DD/MM/YYYY',
  decimalSeparator: ',',
  signConvention: 'SIGNED',
  ...change,
});

/** The paths of the fields that the schema refuses, as the API names them. */
const refused = (change: object): string[] => {
  const result = createImportTemplateSchema.safeParse(template(change));
  return result.success
    ? []
    : result.error.issues.map(({ path }) => path.join('.'));
};
const withFields = (fields: object) => ({
  columns: { ...NAMED, fields: { ...NAMED.fields, ...fields } },
});

describe('the schemas of an import template (ADR-0010)', () => {
  it('take both shapes of the columns', () => {
    expect(refused({})).toEqual([]);
    expect(refused({ columns: POSITIONED, startRow: 1 })).toEqual([]);
  });

  it('parse {} to {} in an update: no default slips into it', () => {
    expect(updateImportTemplateSchema.parse({})).toEqual({});
  });

  it('give the names of the columns without the spaces around them, in NFC', () => {
    const { columns } = createImportTemplateSchema.parse(
      template(withFields({ date: ' Date ', notes: 'Attivita\u0300' })),
    );
    expect(columns.fields).toMatchObject({
      date: 'Date',
      notes: 'Attivit\u00e0',
    });
  });

  it.each<[string, object, string[]]>([
    [
      'a missing date',
      { columns: { ...NAMED, fields: { description: 'T', amount: 'A' } } },
      ['columns.fields.date'],
    ],
    [
      'a missing description',
      { columns: { ...NAMED, fields: { date: 'D', amount: 'A' } } },
      ['columns.fields.description'],
    ],
    [
      'a missing amount',
      { columns: { ...NAMED, fields: { date: 'D', description: 'T' } } },
      ['columns.fields.amount'],
    ],
    [
      'a position with a header row',
      withFields({ date: 1 }),
      ['columns.fields.date'],
    ],
    [
      'a name without a header row',
      {
        columns: { ...POSITIONED, fields: { ...POSITIONED.fields, date: 'D' } },
        startRow: 1,
      },
      ['columns.fields.date'],
    ],
    [
      'position 0',
      {
        columns: { ...POSITIONED, fields: { ...POSITIONED.fields, date: 0 } },
        startRow: 1,
      },
      ['columns.fields.date'],
    ],
    [
      'a name of spaces only',
      withFields({ notes: '   ' }),
      ['columns.fields.notes'],
    ],
    [
      'two names that differ only by spaces',
      withFields({ notes: ' Text ' }),
      ['columns.fields.notes'],
    ],
    [
      'a field that does not exist',
      withFields({ foo: 'X' }),
      ['columns.fields'],
    ],
    [
      'a filter without a value',
      { columns: { ...NAMED, filter: { column: 'Product' } } },
      ['columns.filter.value'],
    ],
    [
      'a filter without a column',
      { columns: { ...NAMED, filter: { value: 'Current' } } },
      ['columns.filter.column'],
    ],
    [
      'a file without a header row and no start',
      { columns: POSITIONED },
      ['startRow'],
    ],
    ['a start row of 0', { columns: POSITIONED, startRow: 0 }, ['startRow']],
    ['a start row of 51', { columns: POSITIONED, startRow: 51 }, ['startRow']],
    ['a start row with a header row', { startRow: 2 }, ['startRow']],
    [
      'a booked value without its column',
      { bookedValue: 'Booked' },
      ['bookedValue'],
    ],
    [
      'a booking status without its value',
      withFields({ bookingStatus: 'Status' }),
      ['bookedValue'],
    ],
    ['a window of 0 days', { matchWindowDays: 0 }, ['matchWindowDays']],
    ['a window of 91 days', { matchWindowDays: 91 }, ['matchWindowDays']],
    [
      'a date format that cannot be read',
      { dateFormat: 'dd/mm/yyyy' },
      ['dateFormat'],
    ],
    ['a delimiter that is not known', { delimiter: '~' }, ['delimiter']],
    [
      'a decimal separator that is not known',
      { decimalSeparator: ' ' },
      ['decimalSeparator'],
    ],
    ['a header of empty cells', { header: ['', ' '] }, ['header']],
    [
      'a header of 101 cells',
      { header: ['Date', 'Text', 'Amount', ...Array<string>(98).fill('x')] },
      ['header'],
    ],
    [
      '51 prefixes',
      { payeePrefixes: Array.from({ length: 51 }, (_, i) => `P${i}`) },
      ['payeePrefixes'],
    ],
    [
      'a wording of 101 characters',
      { genericTexts: ['x'.repeat(101)] },
      ['genericTexts.0'],
    ],
    ['an empty wording', { payeePrefixes: ['POS', ' '] }, ['payeePrefixes.1']],
    [
      'a wording twice, ignoring case and spaces',
      { payeePrefixes: ['PAGAMENTO POS', 'STORNO', ' pagamento  pos'] },
      ['payeePrefixes.2'],
    ],
    [
      'a NUL character in a wording',
      { genericTexts: ['a\u0000b'] },
      ['genericTexts.0'],
    ],
    [
      'half a character in a wording',
      { payeePrefixes: ['a\ud800'] },
      ['payeePrefixes.0'],
    ],
    [
      'half a character in the name of a column',
      withFields({ notes: '\ud800' }),
      ['columns.fields.notes'],
    ],
    [
      'half a character in the header',
      { header: ['Date', 'Text', 'Amount', '\udc00'] },
      ['header.3'],
    ],
    [
      'a bank category twice, ignoring case',
      {
        categoryMappings: [
          { bankCategory: 'Bar', categoryId: testId('a') },
          { bankCategory: 'BAR ', categoryId: testId('b') },
        ],
      },
      ['categoryMappings.1.bankCategory'],
    ],
    [
      '201 mappings',
      {
        categoryMappings: Array.from({ length: 201 }, (_, i) => ({
          bankCategory: `C${i}`,
          categoryId: testId('a'),
        })),
      },
      ['categoryMappings'],
    ],
  ])('refuse %s, naming the field', (_, change, paths) => {
    expect(refused(change)).toEqual(paths);
  });

  it('take the largest lists', () => {
    const texts = Array.from({ length: 50 }, (_, i) =>
      String(i).padEnd(100, 'x'),
    );
    const change = {
      payeePrefixes: texts,
      genericTexts: texts,
      categoryMappings: Array.from({ length: 200 }, (_, i) => ({
        bankCategory: String(i).padEnd(100, 'x'),
        categoryId: testId('a'),
      })),
    };
    expect(refused(change)).toEqual([]);
  });

  it('measure the cells of a header without the spaces around them', () => {
    const header = ['Date', 'Text', 'Amount', ` ${'x'.repeat(100)} `];
    expect(refused({ header })).toEqual([]);
    expect(refused({ header: [...header, 'x'.repeat(101)] })).toEqual([
      'header.4',
    ]);
  });

  it('take a header whose cells at the end are empty', () => {
    const header = ['Date', 'Text', 'Amount', '', ''];
    expect(
      createImportTemplateSchema.parse(template({ header })).header,
    ).toEqual(['Date', 'Text', 'Amount']);
  });

  it('refuse in an update two parts that do not agree, and leave the rest to the saved template', () => {
    const paths = (body: object) =>
      updateImportTemplateSchema
        .safeParse(body)
        .error?.issues.map(({ path }) => path.join('.'));
    expect(paths({ columns: NAMED, signConvention: 'IN_OUT' })).toEqual([
      'columns.fields.in',
      'columns.fields.out',
      'columns.fields.amount',
    ]);
    expect(paths({ signConvention: 'IN_OUT' })).toBeUndefined();
    expect(paths({ columns: POSITIONED })).toBeUndefined();
  });

  it('take null in an update for what a template can do without', () => {
    const cleared = { startRow: null, delimiter: null, bookedValue: null };
    expect(updateImportTemplateSchema.parse(cleared)).toEqual(cleared);
    expect(updateImportTemplateSchema.safeParse({ header: null }).success).toBe(
      false,
    );
  });
});
