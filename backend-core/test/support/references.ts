/**
 * Every composite foreign key between models, `Table.column -> Target ON_DELETE`,
 * and what deleting its target does, as data-model.md describes it (D-29, D-91,
 * D-95, D-106, D-127). `userId -> User` is not listed: it cascades on every
 * table, so deleting a user deletes their rows. The foreign-keys suite checks
 * the list against the database, and writes through each reference with
 * another user's id (D-111).
 */
export const REFERENCES = [
  'Account.defaultImportTemplateId -> ImportTemplate RESTRICT',
  'Category.groupId -> CategoryGroup RESTRICT',
  'ImportTemplateCategoryMapping.categoryId -> Category CASCADE',
  'ImportTemplateCategoryMapping.templateId -> ImportTemplate CASCADE',
  'MonthlyBudget.categoryId -> Category CASCADE',
  'Payee.defaultCategoryId -> Category RESTRICT',
  'RuleAction.accountId -> Account CASCADE',
  'RuleAction.categoryId -> Category CASCADE',
  'RuleAction.payeeId -> Payee CASCADE',
  'RuleAction.ruleId -> Rule CASCADE',
  'RuleCondition.ruleId -> Rule CASCADE',
  'RuleConditionReference.accountId -> Account CASCADE',
  'RuleConditionReference.conditionId -> RuleCondition CASCADE',
  'RuleConditionReference.payeeId -> Payee CASCADE',
  'SavingsGoal.accountId -> Account RESTRICT',
  'SavingsGoal.activeAccountId -> Account RESTRICT',
  'Transaction.accountId -> Account RESTRICT',
  'Transaction.categoryId -> Category RESTRICT',
  'Transaction.payeeId -> Payee RESTRICT',
  'Transaction.transferId -> Transaction RESTRICT',
];
