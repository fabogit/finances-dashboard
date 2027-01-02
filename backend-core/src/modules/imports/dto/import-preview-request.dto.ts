import { z } from 'zod';
import { idSchema } from '../../../common/id.schema.js';
import { importMappingSchema } from '../../import-templates/dto/import-mapping.dto.js';

/** The ids of the form, next to the file. */
const IDS = {
  accountId: idSchema.meta({
    description:
      'The account of the file, always chosen by the user (D-15); a closed one answers 409',
  }),
  importTemplateId: idSchema.optional().meta({
    description:
      'The template to read the file with; left out, the default of the account, then the one whose saved header is in the file',
  }),
};

/** A text field of the form that holds JSON. The message has no piece of it. */
const jsonText = z.string().transform((text, context): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    context.addIssue({ code: 'custom', message: 'is not valid JSON' });
    return z.NEVER;
  }
});

/** The fields of the form of an import, as Swagger shows them. */
export const importPreviewFormFields = {
  ...IDS,
  mapping: importMappingSchema.optional().meta({
    description:
      'A mapping made by hand for this file, as JSON, in place of importTemplateId: nothing is saved. POST /import-templates saves it, with a name',
  }),
};

/**
 * The fields of the form of an import, next to its file: the account, and what
 * reads the file when the user says it.
 */
export const importPreviewRequestSchema = z
  .object({ ...IDS, mapping: jsonText.pipe(importMappingSchema).optional() })
  .refine(
    ({ importTemplateId, mapping }) =>
      importTemplateId === undefined || mapping === undefined,
    { path: ['mapping'], error: 'cannot be sent with importTemplateId' },
  );

export type ImportPreviewRequestDto = z.infer<
  typeof importPreviewRequestSchema
>;
