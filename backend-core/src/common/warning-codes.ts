/**
 * What a deletion preview warns about, each code defined once; the lists of
 * the categories and of the payees take the ones they answer.
 */
export const WarningCode = {
  CONDITIONS_ON_DELETED_PAYEE: 'CONDITIONS_ON_DELETED_PAYEE',
  MERGE_SUGGESTED: 'MERGE_SUGGESTED',
  MONTHLY_BUDGETS_DELETED: 'MONTHLY_BUDGETS_DELETED',
  RULES_LEFT_WITHOUT_ACTIONS: 'RULES_LEFT_WITHOUT_ACTIONS',
  RULE_ACTIONS_REMOVED: 'RULE_ACTIONS_REMOVED',
  TEMPLATE_MAPPINGS_REMOVED: 'TEMPLATE_MAPPINGS_REMOVED',
} as const;
