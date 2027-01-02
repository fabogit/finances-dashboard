import { testId } from '../../../../test/support/ids.js';
import { importPreviewRequestSchema } from './import-preview-request.dto.js';

const accountId = testId('checking');
const MAPPING = {
  columns: {
    hasHeader: true,
    fields: { date: 'Date', description: 'Text', amount: 'Amount' },
  },
  dateFormat: 'DD/MM/YYYY',
  decimalSeparator: ',',
  signConvention: 'SIGNED',
};

const issuesOf = (fields: object) =>
  importPreviewRequestSchema
    .safeParse({ accountId, ...fields })
    .error?.issues.map(({ path, message }) => `${path.join('.')}: ${message}`);

describe('the fields of the form of an import (#191)', () => {
  it('reads the mapping from its JSON, with the rules of a template', () => {
    expect(
      importPreviewRequestSchema.parse({
        accountId: accountId.toUpperCase(),
        mapping: JSON.stringify(MAPPING),
      }),
    ).toEqual({ accountId, mapping: MAPPING });
    expect(
      issuesOf({
        mapping: JSON.stringify({ ...MAPPING, bookedValue: 'Booked' }),
      }),
    ).toEqual([
      'mapping.bookedValue: not used without a booking status column',
    ]);
  });

  it('refuses a mapping that is not JSON, and repeats nothing of it', () => {
    expect(issuesOf({ mapping: '{"name": SECRET' })).toEqual([
      'mapping: is not valid JSON',
    ]);
    // The field sent twice.
    expect(issuesOf({ mapping: ['{}', '{}'] })).toHaveLength(1);
  });

  it('refuses a template and a mapping together', () => {
    expect(
      issuesOf({
        importTemplateId: testId('template'),
        mapping: JSON.stringify(MAPPING),
      }),
    ).toEqual(['mapping: cannot be sent with importTemplateId']);
  });

  it('needs the account', () => {
    expect(issuesOf({ accountId: undefined })).toHaveLength(1);
    expect(issuesOf({ importTemplateId: '' })).toHaveLength(1);
  });
});
