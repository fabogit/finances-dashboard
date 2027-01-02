import { importMappingSchema } from './import-mapping.dto.js';

const MAPPING = {
  columns: {
    hasHeader: true,
    fields: { date: 'Date', description: 'Text', amount: 'Amount' },
  },
  dateFormat: 'DD/MM/YYYY',
  decimalSeparator: ',',
  signConvention: 'SIGNED',
};

const refused = (change: object): string[] => {
  const result = importMappingSchema.safeParse({ ...MAPPING, ...change });
  return result.success
    ? []
    : result.error.issues.map(({ path }) => path.join('.'));
};

// The rules are those of a template: create-import-template.dto.spec.ts has
// each of them.
describe('a mapping made by hand (#191)', () => {
  it('is a template without a name', () => {
    expect(refused({})).toEqual([]);
    expect(importMappingSchema.parse(MAPPING)).toEqual(MAPPING);
  });

  it('is checked whole, as a template: a part that is left out is not there', () => {
    expect(refused({ signConvention: 'IN_OUT' })).toEqual([
      'columns.fields.in',
      'columns.fields.out',
      'columns.fields.amount',
    ]);
    expect(
      refused({
        columns: { hasHeader: false, fields: MAPPING.columns.fields },
      }),
    ).toContain('columns.fields.date');
    expect(
      refused({
        columns: {
          hasHeader: false,
          fields: { date: 1, description: 2, amount: 3 },
        },
      }),
    ).toEqual(['startRow']);
    expect(refused({ bookedValue: 'Booked' })).toEqual(['bookedValue']);
  });
});
