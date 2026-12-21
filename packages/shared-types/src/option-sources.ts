// ─── Option Sources ───────────────────────────────────────────

export type OptionSourceType = "static" | "base_table" | "entity_list";
export type EntityListType = "members" | "projects" | "tags" | "sections" | "gtd_items";

export type OptionItem = {
  value: string;
  label: string;
  labelAr?: string;
  active: boolean;
  extra?: Record<string, unknown>; // Additional columns for cascade/prefill
};

export type OptionSourceDTO = {
  id: string;
  workspaceId: string;
  name: string;
  nameAr?: string | null;
  description?: string | null;
  type: OptionSourceType;
  tableId?: string | null;
  tableName?: string | null;
  displayColumn?: string | null;
  valueColumn?: string | null;
  extraColumns?: { fieldId: string; alias: string }[] | null;
  entityType?: EntityListType | null;
  options?: OptionItem[] | null;
  optionCount?: number;
  createdAt: string;
  updatedAt: string;
};

// ─── Resolved Options (what the form field actually renders) ──

export type ResolvedOption = {
  value: string;
  label: string;
  labelAr?: string;
  extra?: Record<string, unknown>;
};

// ─── Condition DSL (reuses workflow pattern) ──────────────────

export type FormConditionOperator =
  | "equals" | "not_equals"
  | "contains" | "not_contains"
  | "is_empty" | "is_not_empty"
  | "greater_than" | "less_than"
  | "is_in" | "not_in"
  | "matches_regex";

export type FieldCondition = {
  field: string;         // form field key
  operator: FormConditionOperator;
  value: unknown;
};

export type ConditionRule = {
  conditions: FieldCondition[];
  logic: "AND" | "OR" | string; // string for custom: "(1 AND 2) OR 3"
};

// ─── Cascade Rule ─────────────────────────────────────────────

export type CascadeRule = {
  parentFieldKey: string;          // which form field drives this one
  filterColumn: string;            // which column on the option source to match
  operator: "equals" | "contains" | "is_in";
  emptyParentBehavior: "disable" | "show_all";
  // Prefill mode — when set, the child field's VALUE is populated from the
  // parent option's `extra[<alias>]` whenever the parent changes. The child's
  // own option source / static options are ignored in this mode (the field
  // typically renders as text/readonly).
  prefillFromExtra?: string;
};

// ─── Extended FormFieldDef (replaces the simple version) ──────

export type FormFieldDefExtended = {
  key: string;
  type: string;  // FormFieldType
  label: string;
  labelAr?: string;
  placeholder?: string;
  placeholderAr?: string;
  helperText?: string;
  helperTextAr?: string;
  required: boolean;
  // Static options (legacy — use optionSourceId when possible)
  options?: string[];
  // Option Source binding
  optionSourceId?: string;
  // Cascade rules
  cascadeRules?: CascadeRule[];
  // Conditional visibility/required/validation
  visibilityRule?: ConditionRule;
  requiredRule?: ConditionRule;
  validationRule?: { rule: ConditionRule; regex?: string; message?: string; messageAr?: string };
  disableRule?: ConditionRule;
  // Layout
  columnSpan?: 1 | 2 | 3;  // grid columns this field occupies
  sectionId?: string;       // which section this field belongs to
};

// ─── Form Layout Blocks ───────────────────────────────────────

export type FormLayoutBlockType = "section" | "divider" | "richtext" | "pagebreak";

export type FormLayoutBlock = {
  id: string;
  type: FormLayoutBlockType;
  label?: string;
  labelAr?: string;
  description?: string;
  descriptionAr?: string;
  icon?: string;
  slug?: string;            // unique within form, for condition references
  ownerRole?: string;       // workspace role or user field key
  visibilityRule?: ConditionRule;
  position: number;
};
