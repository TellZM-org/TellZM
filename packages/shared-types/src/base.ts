// Dynamic data tables — shared types (feature 029)

export type FieldType =
  | "text"
  | "long_text"
  | "number"
  | "date"
  | "datetime"
  | "checkbox"
  | "select"
  | "multi_select"
  | "user"
  | "attachment"
  | "relation"
  | "checklist"
  | "url"
  | "email"
  | "rich_text"
  | "formula";

export type SelectOption = { id: string; label: string; color: string };

export type FieldTypeConfig =
  | { type: "text" }
  | { type: "long_text" }
  | { type: "number"; precision?: number; prefix?: string; suffix?: string }
  | { type: "date" }
  | { type: "datetime" }
  | { type: "checkbox" }
  | {
      type: "select";
      options: SelectOption[];
      sourceTableId?: string;
      sourceLabelFieldId?: string;
      optionsMode?: "inline" | "linked";
      /** Output-only: set by the API when `optionsMode === "linked"` so the
       * field-edit dialog can still surface the saved inline list. */
      inlineOptions?: SelectOption[];
      /** Frozen labels per option id, written on first selection. Used to
       *  protect existing entries from source rename / deletion / table swap. */
      cachedLabels?: Record<string, string>;
    }
  | {
      type: "multi_select";
      options: SelectOption[];
      sourceTableId?: string;
      sourceLabelFieldId?: string;
      optionsMode?: "inline" | "linked";
      inlineOptions?: SelectOption[];
      cachedLabels?: Record<string, string>;
    }
  | { type: "user" }
  | {
      type: "attachment";
      maxSizeMb?: number;
      /** Cap on how many files one cell can hold. Defaults to 10. */
      maxFiles?: number;
      /** `accept` attribute passed to the file picker, e.g. "image/*". */
      accept?: string;
    }
  | {
      type: "relation";
      targetTableId: string;
      cardinality: "single" | "multi" | "many_to_many";
      inverseFieldId?: string | null;
      targetType?: string;
    }
  | { type: "checklist" }
  | { type: "url" }
  | { type: "email" }
  | { type: "rich_text" }
  | {
      /** Read-only computed column. `expression` is a spreadsheet-style
       *  formula that may start with `=` (the prefix is stripped); references
       *  to other columns on the same row use `{Field Name}` syntax (Airtable
       *  convention) or `@fieldId`. Supported types: number, string, boolean,
       *  null. See `helpers/formula.ts` for the function catalogue. */
      type: "formula";
      expression: string;
      /** Hint for display formatting; the evaluator's output type is dynamic
       *  but the cell renderer uses this to decide on rounding etc. */
      returnType?: "number" | "string" | "boolean" | "date";
    };

export type AttachmentValue = {
  attachmentId: string;
  url: string;
  filename: string;
  sizeBytes: number;
  /** Set on uploads made through the media cell — lets readers decide between
   *  an image preview and a file chip without sniffing the filename. */
  mimeType?: string;
};

export type FieldValue =
  | string
  | number
  | boolean
  | string[]
  | { userId: string }
  | AttachmentValue
  | AttachmentValue[]
  | null;

export type BaseField = {
  id: string;
  tableId: string;
  name: string;
  type: FieldType;
  config: FieldTypeConfig;
  position: number;
  isPrimary: boolean;
  isStale?: boolean;
  isSystem?: boolean;
  deletedAt: string | null;
};

/** Sanitized field config for GET /forms/views/:token — no internal topology. */
export type PublicFieldTypeConfig =
  | Exclude<
      FieldTypeConfig,
      { type: "relation" } | { type: "select" } | { type: "multi_select" }
    >
  | { type: "relation"; cardinality: "single" | "multi" | "many_to_many" }
  | {
      type: "select";
      options: SelectOption[];
      cachedLabels?: Record<string, string>;
    }
  | {
      type: "multi_select";
      options: SelectOption[];
      cachedLabels?: Record<string, string>;
    };

/** Public form schema field — omits tableId and strips internal config ids. */
export type PublicFormField = Omit<BaseField, "tableId" | "config"> & {
  config: PublicFieldTypeConfig;
};

import type { CaptchaProvider } from "./captcha.js";

export type PublicFormSchema = {
  view: { id: string; name: string };
  captcha?: { provider: CaptchaProvider; siteKey: string } | null;
  form: {
    title?: string;
    description?: string;
    submitLabel?: string;
    successMessage?: string;
    fields: PublicFormField[];
    fieldHelpText?: Record<string, string>;
    identifierFieldId?: string;
    repeatPolicy?: "allow" | "reject" | "update";
  };
};

export type BaseRecord = {
  id: string;
  tableId: string;
  values: Record<string, FieldValue>;
  __quarantine?: Record<string, FieldValue>;
  createdById: string;
  sourceType?: string | null;
  sourceEntityId?: string | null;
  sourceEntityName?: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
};

export type BaseTable = {
  id: string;
  workspaceId: string;
  name: string;
  icon: string | null;
  description: string | null;
  primaryFieldId: string | null;
  fields: BaseField[];
  assignedToCompanyId: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
};

export type SystemTableKey = "tasks" | "projects" | "routine_runs";

export type SourceRef =
  | { kind: "custom"; id: string }
  | { kind: "system"; id: SystemTableKey };

export type ProjectedRecord = {
  id: string;
  sourceRef: SourceRef;
  values: Record<string, FieldValue>;
  isReadOnly: boolean;
  /**
   * Who created the record, when the source knows. Custom tables (space
   * entries) always carry it; the system-table adapters (tasks, projects,
   * routine runs) project entities with their own ownership models and leave
   * it undefined rather than inventing a value.
   *
   * The display name is attached separately as `values.__createdByName` by
   * the space enrichment, in the same batched user lookup that resolves
   * assignee names.
   */
  createdById?: string;
  sourceType?: string | null;
  sourceEntityId?: string | null;
  sourceEntityName?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type SystemTableSchema = {
  key: SystemTableKey;
  fields: BaseField[];
};

// ─── Filter / Sort / Group ──────────────────────────────────

export type FilterOp =
  | "equals" | "contains" | "starts_with" | "is_empty"
  | "eq" | "neq" | "lt" | "lte" | "gt" | "gte"
  | "on" | "before" | "after" | "in_range"
  | "is" | "is_not" | "is_any_of" | "is_none_of"
  | "contains_any" | "contains_all"
  | "is_true" | "is_false";

export type FilterValue =
  | string
  | number
  | boolean
  | string[]
  | { from?: string; to?: string }
  | null;

export type FilterLeaf = {
  fieldId: string;
  op: FilterOp;
  value: FilterValue;
};

export type FilterTree = {
  op: "and";
  children: FilterLeaf[];
};

export type SortDirection = "asc" | "desc";
export type SortSpec = Array<{ fieldId: string; direction: SortDirection }>;
export type GroupBy = { fieldId: string } | null;

export type BaseViewType = "table" | "kanban" | "list" | "calendar" | "timeline" | "form" | "pivot";

export type ViewTypeConfig =
  | {
      type: "table";
      columnWidths?: Record<string, number>;
      wrapCells?: boolean;
      /** Tints each row by the colour of its option on this select field. (058 US 7) */
      rowColor?: { fieldId: string };
      /** Bucket granularity when `groupBy` resolves to a date/datetime field. (058 US 5) */
      groupByDateBucket?: "day" | "week" | "month";
      /** Render a virtual row-number column at the left of the grid. View-only
       *  artifact — not stored on BaseTable. Defaults to true when unset so
       *  every table view shows row numbers out of the box. */
      showIndexColumn?: boolean;
    }
  | { type: "kanban"; groupByFieldId: string }
  | { type: "list" }
  | {
      type: "calendar";
      dateFieldId: string;
      /** When set, multi-day events render as ranges; resize the right edge to update only the end. (058 US 11) */
      endDateFieldId?: string;
      /** Optional select field whose option colour tints each event. (058 US 11) */
      colorFieldId?: string;
    }
  | { type: "timeline"; startFieldId: string; endFieldId?: string }
  | {
      /** Excel-style pivot. Records are grouped by the combination of every
       *  row dimension and every column dimension; the chosen aggregator is
       *  then applied to valueFieldId. With multiple row dimensions, row
       *  labels render hierarchically (outer dimensions span their inner
       *  groups). Same for multiple column dimensions, in the column headers.
       *  When columnFieldIds is empty the pivot reduces to a single
       *  aggregated column. */
      type: "pivot";
      rowFieldIds: string[];
      columnFieldIds?: string[];
      valueFieldId?: string;
      aggregator: "count" | "sum" | "avg" | "min" | "max";
      /** Bucket granularity when a dimension resolves to a date/datetime field. */
      dateBucket?: "day" | "week" | "month";
      /** Show row / column totals. */
      showRowTotals?: boolean;
      showColumnTotals?: boolean;
    }
  | {
      // 058 US 10 — sixth view type: a Form bound to the same source.
      type: "form";
      title?: string;
      description?: string;
      submitLabel?: string;
      successMessage?: string;
      /** Subset of source fields to render on the form, in the declared order. */
      visibleFieldIds: string[];
      fieldHelpText?: Record<string, string>;
      /** false ⇒ public via the form's token; true ⇒ workspace-member only. */
      requiresAuth: boolean;
      /** 32-byte url-safe random; minted server-side. Public form lives at /forms/views/<token>. */
      token?: string;

      // ── 062: identifier + repeat submissions ──

      /**
       * The one exposed field that identifies who or what a submission is about
       * — an email, an order number, a student id (FR-017).
       *
       * MUST be one of `visibleFieldIds`, enforced when the config is saved
       * rather than when a stranger submits: an identifier the form does not
       * expose makes *every* submission fail the missing-identifier check, so
       * the form would accept nothing and only reveal it to the public.
       *
       * Absent ⇒ the form declares no identifier (FR-022).
       */
      identifierFieldId?: string;

      /**
       * What happens when an identifier submits again (FR-018 + FR-020 in one
       * enum, so no meaningless combination is representable):
       *   "allow"  — record both. The default, and the safe direction: an extra
       *              entry loses nothing, a refused genuine report does.
       *   "reject" — refuse the second, leave the first untouched.
       *   "update" — revise the first with the new values.
       *
       * Requires `identifierFieldId`; without one there is nothing to
       * deduplicate on. Treated as "allow" when absent.
       *
       * NOTE on "update": an identifier is an unverified claim, so this turns it
       * into an edit credential — anyone who guesses a colleague's value can
       * revise their submission (FR-020a). The UI must say so at the point of
       * choosing.
       */
      repeatPolicy?: "allow" | "reject" | "update";

      /**
       * When the publisher acknowledged that publishing exposes an address
       * accepting writes from anyone holding it (FR-002). Publishing without it
       * is refused. A timestamp rather than a boolean so there is an audit trail
       * of *when* the exposure was accepted.
       */
      publishAcknowledgedAt?: string;

      /**
       * Who published it, or took it over since (spec 088). The form writes in this person's name and with their role
       * in the space. `requiresAuth`, `token`, `publishAcknowledgedAt` and this are set by the server only, through the
       * publish and unpublish routes.
       */
      publishedById?: string;

      /**
       * FR-008 — which kind of entry this form files.
       *
       * Injected server-side at submit time; a submitter can never choose it.
       * When set, the exposable fields are limited to what that content type
       * can carry, so a form cannot offer a field the resulting entry would be
       * rejected for holding.
       */
      contentTypeId?: string;

      /**
       * Optional per-form daily cap on NEW submissions (create path only).
       * Absent or null ⇒ unlimited. Complements the per-IP rate limit.
       */
      dailySubmissionQuota?: number;
    };

/**
 * Reserved honeypot key on public form submits. Not a table field id (those are
 * cuids); bots that fill every input hit this, humans never see it.
 */
export const PUBLIC_FORM_HONEYPOT_FIELD_KEY = "_hp_url" as const;

export type BaseViewConfig = {
  filter: FilterTree;
  sort: SortSpec;
  groupBy: GroupBy;
  visibleFieldIds: string[];
  typeConfig: ViewTypeConfig;
};

export type BaseViewPrivacy = "private" | "workspace";

export type BaseView = {
  id: string;
  workspaceId: string;
  source: SourceRef;
  name: string;
  type: BaseViewType;
  config: BaseViewConfig;
  privacy: BaseViewPrivacy;
  createdById: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
};

// ─── Socket events ──────────────────────────────────────────

/** Everybody in the workspace gets them, guests too, and tables are closed to guests: ids only, no names or values. */
export type BaseSocketEvent =
  | { type: "base:table_updated"; workspaceId: string; tableId: string }
  | { type: "base:table_deleted"; workspaceId: string; tableId: string }
  | { type: "base:field_updated"; workspaceId: string; tableId: string; fieldId: string; deleted?: boolean }
  | { type: "base:record_upserted"; workspaceId: string; tableId: string; recordId: string }
  | { type: "base:record_deleted"; workspaceId: string; tableId: string; recordId: string }
  | {
      type: "base:records_bulk";
      workspaceId: string;
      tableId: string;
      upserts: BaseRecord[];
      deletes: string[];
    }
  | { type: "base:view_updated"; workspaceId: string; viewId: string }
  | { type: "base:view_deleted"; workspaceId: string; viewId: string; createdById: string };

// ─── 058 — view share + form + import + activity DTOs ───────

/** Public-token-bearing share row (058 US 13). On mint the response carries
 *  the FULL token once; subsequent reads expose `tokenPreview` only. */
export type BaseViewShareDTO = {
  id: string;
  viewId: string;
  /** Set only on the initial mint response. */
  token?: string;
  /** Always present; e.g. "Aab6…3xZ9". */
  tokenPreview: string;
  isEnabled: boolean;
  expiresAt: string | null;
  revokedAt: string | null;
  createdById: string;
  createdAt: string;
};

export type MintViewShareInput = {
  expiresAt?: string;
  /** Required acknowledgement of public-data exposure. Server returns 400 ACKNOWLEDGEMENT_REQUIRED if missing. */
  acknowledged: true;
};

/** Public form submission body (058 US 10). */
export type FormSubmitInput = {
  values: Record<string, FieldValue>;
};

/** One pre-flight CSV import row's outcome (058 US 9 dry-run). */
export type ImportCsvDryRunRow = {
  rowIndex: number;
  values: Record<string, FieldValue>;
  errors: Array<{ fieldId: string; reason: string }>;
};

/** Per-record activity log entry returned by the BaseRecord activity feed (058 US 12). */
export type RecordActivityEntry = {
  id: string;
  verb:
    | "record.created"
    | "record.field_updated"
    | "record.deleted"
    | "record.restored"
    | "record.bulk_imported";
  actor: { id: string; name: string | null; avatarUrl: string | null } | null;
  fieldChanges?: Array<{
    fieldId: string;
    fieldName: string;
    from: FieldValue | null;
    to: FieldValue | null;
  }>;
  truncated?: boolean;
  source?: "manual" | "csv_import" | "form_view";
  createdAt: string;
};
