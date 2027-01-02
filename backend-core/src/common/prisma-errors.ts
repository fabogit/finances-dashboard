import { Prisma } from '@prisma/client';

/*
 * What a Prisma error says about the database error behind it, as the
 * PostgreSQL driver adapter of Prisma 7 reports it. The global exception
 * filter answers with it, and a repository that turns a database error into
 * an error of its domain (a name already taken) reads it the same way.
 */

/** The codes of the errors of Prisma that code compares, by what they mean. */
export const PrismaErrorCode = {
  UNIQUE_CONSTRAINT: 'P2002',
  FOREIGN_KEY: 'P2003',
  RAW_QUERY: 'P2010',
  RECORD_NOT_FOUND: 'P2025',
  TRANSACTION_API: 'P2028',
  TRANSACTION_CONFLICT: 'P2034',
} as const;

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

/** The word of the driver adapter for an error it has no word for. */
const UNNAMED_REASON = 'postgres';

/**
 * The word of the driver adapter for a required field left empty (23502). It
 * looks for the fields in the detail of PostgreSQL, which for this error is the
 * whole row: what it finds there is a value, never a field.
 */
const REQUIRED_FIELD_EMPTY = 'NullConstraintViolation';

/** The form of a name of the schema, which a value of a row rarely has. */
const SCHEMA_NAME = /^[\w.]+$/;

/** What the adapter leaves after the column of a write that did not find it. */
const OF_RELATION = / of relation [\w.]+$/;

/**
 * What a Prisma error says about the database in words that are never the
 * user's: the reason, one of the fixed words of the driver adapter, and the
 * names of the schema. The adapter gives them apart from its message, which can
 * cite a value. Each is undefined when it is not known.
 */
export interface DatabaseErrorNames {
  reason?: string;
  /** The table of the error, or the model of the operation. */
  table?: string;
  column?: string;
  /** The name of the constraint, or its fields separated by commas. */
  constraint?: string;
}

/** The names a Prisma error gives, without its message (D-171). */
export function databaseNamesOf(
  exception: Prisma.PrismaClientKnownRequestError,
): DatabaseErrorNames {
  const adapterError = exception.meta?.driverAdapterError as
    | {
        cause?: {
          kind?: unknown;
          table?: unknown;
          column?: unknown;
          constraint?: { index?: unknown; fields?: unknown };
        };
      }
    | undefined;
  const cause = adapterError?.cause;
  const nameOf = (value: unknown): string | undefined =>
    typeof value === 'string' && SCHEMA_NAME.test(value) ? value : undefined;
  const reason = nameOf(cause?.kind);
  const fields =
    reason === REQUIRED_FIELD_EMPTY ? undefined : cause?.constraint?.fields;

  return {
    reason: reason === UNNAMED_REASON ? undefined : reason,
    table: nameOf(cause?.table) ?? nameOf(exception.meta?.modelName),
    column: nameOf(
      typeof cause?.column === 'string'
        ? cause.column.replace(OF_RELATION, '')
        : undefined,
    ),
    constraint:
      nameOf(cause?.constraint?.index) ??
      (Array.isArray(fields) && fields.every(nameOf)
        ? fields.join(',')
        : undefined),
  };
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
 * The fields of the constraint that keeps a name unique per user, as
 * `uniqueFieldsOf` names them (D-79).
 */
export const USER_NAME_KEY_FIELDS = 'userId, nameKey';

/**
 * Whether a write failed on the unique constraint of `model` with `fields`
 * (P2002), named as `uniqueFieldsOf` names them.
 */
export function isUniqueConflict(
  error: unknown,
  model: Prisma.ModelName,
  fields: string,
): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === PrismaErrorCode.UNIQUE_CONSTRAINT &&
    error.meta?.modelName === model &&
    uniqueFieldsOf(error) === fields
  );
}

/**
 * Whether an update found no row (P2025): one deleted by another write
 * between the read of the service and the update.
 */
export function isRecordMissing(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === PrismaErrorCode.RECORD_NOT_FOUND
  );
}

/**
 * Whether a write failed on a foreign key (P2003): the row it points to is
 * gone, or a row still points to the one it deletes.
 */
export function isForeignKeyViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === PrismaErrorCode.FOREIGN_KEY
  );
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
