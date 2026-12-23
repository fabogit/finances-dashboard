/**
 * The key that makes a user-visible name unique ignoring case and surrounding
 * spaces: the name trimmed and in lower case, so "Home", "home " and " HOME"
 * all have the key `home` and collide (D-79).
 *
 * Every named model (`Account`, `CategoryGroup`, `Category`, `Payee`,
 * `ImportTemplate`, `SavingsGoal`) stores it in `nameKey`, with a unique
 * constraint in the name's scope, because Prisma can declare neither an index
 * on `lower(name)` nor a partial index (D-110). `SavingsGoal` has the
 * constraint on `activeNameKey`, a copy of `nameKey` that is null while the
 * goal is archived (D-107). This is the one place that computes the key: write
 * it whenever the name is written. Spaces inside the name are kept.
 */
export function toNameKey(name: string): string {
  return name.trim().toLowerCase();
}
