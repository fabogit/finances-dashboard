import type { ScopedTransaction } from '../payees/payee-lock.js';
import { TemplateMissingError } from './import-templates.errors.js';

/*
 * The locks of the import templates (import.md § Concurrent writes). In the
 * order of D-159 a template comes after the accounts, the user's list of
 * rules, the categories and the payees, and before its mappings (D-166). Raw
 * SQL, which the scoping extension does not see: each query filters on
 * `userId`, so the row of another user is never locked nor waited for (D-130).
 */

/**
 * Locks a template `FOR UPDATE`, so that two changes of it run one after the
 * other and each checks what the other left. Throws TemplateMissingError when
 * the user has no such template.
 */
export async function lockTemplate(
  tx: ScopedTransaction,
  userId: string,
  id: string,
): Promise<void> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "ImportTemplate"
    WHERE "userId" = ${userId}::uuid AND "id" = ${id}::uuid
    FOR UPDATE`;
  if (rows.length === 0) throw new TemplateMissingError();
}

/**
 * Locks the accounts whose default is the template, in order of id, before the
 * template itself: a write that holds an account and then points to a template
 * takes them in this order too.
 */
export async function lockAccountsOf(
  tx: ScopedTransaction,
  userId: string,
  templateId: string,
): Promise<void> {
  await tx.$queryRaw`
    SELECT "id" FROM "Account"
    WHERE "userId" = ${userId}::uuid
      AND "defaultImportTemplateId" = ${templateId}::uuid
    ORDER BY "id"
    FOR NO KEY UPDATE`;
}
