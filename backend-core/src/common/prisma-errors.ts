import { Prisma } from '@prisma/client';

/*
 * What a Prisma error says about the database error behind it, as the
 * PostgreSQL driver adapter of Prisma 7 reports it. The global exception
 * filter answers with it, and a repository that turns a database error into
 * an error of its domain (a name already taken) reads it the same way.
 */

/**
 * The PostgreSQL error code (SQLSTATE) behind a Prisma error, as the driver
 * adapter of Prisma 7 reports it; undefined when the error did not come from
 * the database.
 */
export function sqlStateOf(
  exception: Prisma.PrismaClientKnownRequestError,
): string | undefined {
  const adapterError = exception.meta?.driverAdapterError as
    | { cause?: { originalCode?: unknown } }
    | undefined;
  const code = adapterError?.cause?.originalCode;
  return typeof code === 'string' ? code : undefined;
}

/**
 * The fields of the unique constraint behind a P2002. Prisma 7 with the
 * PostgreSQL driver adapter puts no `target` in the meta, only the name of
 * the index; Prisma names it `{Model}_{field}_{field}_key`, or `{Model}_pkey`
 * for the primary key, and field names have no underscore. An index named
 * otherwise is given as it is.
 */
export function uniqueFieldsOf(
  exception: Prisma.PrismaClientKnownRequestError,
): string | undefined {
  const target = exception.meta?.target;
  if (Array.isArray(target)) return target.join(', ');
  if (typeof target === 'string') return target;

  const adapterError = exception.meta?.driverAdapterError as
    | { cause?: { constraint?: { index?: unknown; fields?: unknown } } }
    | undefined;
  const constraint = adapterError?.cause?.constraint;
  if (Array.isArray(constraint?.fields)) return constraint.fields.join(', ');
  const index = constraint?.index;
  if (typeof index !== 'string') return undefined;

  const model = exception.meta?.modelName;
  if (typeof model === 'string') {
    if (index === `${model}_pkey`) return 'id';
    const prefix = `${model}_`;
    if (index.startsWith(prefix) && index.endsWith('_key')) {
      return index
        .slice(prefix.length, -'_key'.length)
        .split('_')
        .map((name) => fieldNamed(model, name))
        .join(', ');
    }
  }
  return index;
}

/**
 * The field of `model` that a piece of an index name stands for. PostgreSQL
 * allows 63 characters in a name and Prisma cuts a longer one inside its last
 * field, so `ImportTemplateCategoryMapping_userId_templateId_bankCategor_key`
 * ends with `bankCategor` for `bankCategory`: the field is the only one of the
 * model that starts with the piece. A piece that is a whole field name, or that
 * more than one field starts with, stays as it is.
 */
export function fieldNamed(model: string, name: string): string {
  const fields = Prisma.dmmf.datamodel.models
    .find((m) => m.name === model)
    ?.fields.map((f) => f.name);
  if (!fields || fields.includes(name)) return name;
  const candidates = fields.filter((f) => f.startsWith(name));
  return candidates.length === 1 ? candidates[0] : name;
}
