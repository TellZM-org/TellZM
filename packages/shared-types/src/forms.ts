import type { CaptchaProvider } from "./captcha.js";
import type { FormFieldDef } from "./page-templates.js";
import type { FormLayoutBlock } from "./option-sources.js";

// ─── Form Status & Submission Status ────────────────────────

export type FormStatus = "draft" | "published" | "archived";
export type SubmissionStatus = "pending" | "in_review" | "approved" | "rejected" | "archived";

export const FORM_STATUSES: FormStatus[] = ["draft", "published", "archived"];
export const SUBMISSION_STATUSES: SubmissionStatus[] = ["pending", "in_review", "approved", "rejected", "archived"];

/** Valid status transitions for forms */
export const FORM_STATUS_TRANSITIONS: Record<FormStatus, FormStatus[]> = {
  draft: ["published"],
  published: ["archived", "draft"],
  archived: ["draft"],
};

/** Valid status transitions for submissions */
export const SUBMISSION_STATUS_TRANSITIONS: Record<SubmissionStatus, SubmissionStatus[]> = {
  pending: ["in_review", "approved", "rejected", "archived"],
  in_review: ["approved", "rejected", "pending"],
  approved: ["archived"],
  rejected: ["pending", "archived"],
  archived: [],
};

// ─── Form DTOs ──────────────────────────────────────────────

export type FormDTO = {
  id: string;
  workspaceId: string;
  slug: string;
  name: string;
  description: string | null;
  icon: string | null;
  status: FormStatus;
  defaultLanguage: string;
  tableId: string;
  tableName: string;
  fields: unknown[];
  fieldMappings: unknown[];
  layout: unknown[];
  settings: Record<string, unknown>;
  links: FormLinkDTO[];
  submissionCount: number;
  linkCount: number;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type FormLinkDTO = {
  id: string;
  entityType: string;
  entityId: string;
  createdAt: string;
};

export type StandaloneSubmissionDTO = {
  id: string;
  formId: string | null;
  // Nullable for anonymous public-form submissions (feature 073).
  submitterId: string | null;
  submitterName: string | null;
  submitterEmail: string | null;
  isAnonymous: boolean;
  values: Record<string, unknown>;
  status: SubmissionStatus;
  sourceType: string | null;
  sourceEntityId: string | null;
  sourceEntityName: string | null;
  language: string | null;
  resultRecordId: string | null;
  createdAt: string;
  updatedAt: string;
};

// ─── Form Automation Types ──────────────────────────────────

export type FormAutoTriggerType =
  | "submission_created"
  | "field_changed"
  | "section_completed"
  | "approval_granted"
  | "status_changed";

export type FormAutoActionType =
  | "create_task"
  | "send_notification"
  | "set_submission_status"
  | "create_space_entry"
  | "create_gtd_item"
  | "trigger_process"
  | "submit_to_routine"
  | "compute_derived_field"
  // Cross-type chaining: clones a project-process (legacy ProcessTemplate) and
  // back-links the new project to the originating form-process instance.
  // config: { process_template_id: string, field_mappings: { [projectField]: string } }
  // - projectField: "name" | "description" | "color" | "icon" | "metadata.<anything>"
  // - value: literal string OR "$master.<field_key>" to pull from the master record's values
  | "clone_project_process";

export type FormAutomationDTO = {
  id: string;
  formId: string;
  name: string;
  triggerType: FormAutoTriggerType;
  triggerConfig: Record<string, unknown>;
  conditions: unknown[];
  actions: { type: FormAutoActionType; config: Record<string, unknown> }[];
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
};

// ─── Form Template ──────────────────────────────────────────

export type FormTemplateDTO = {
  id: string;
  workspaceId: string | null; // null = global
  name: string;
  description: string | null;
  category: string | null;
  schema: {
    fields: unknown[];
    layout: unknown[];
    settings: Record<string, unknown>;
  };
  createdAt: string;
};

// ─── Public (anonymous) platform-form submission (feature 073) ──────────────

/**
 * Schema served to anonymous visitors at GET /forms/public/:token.
 * Rendered by the same `FormRenderer` used for authenticated fills.
 * `fields` is allowlisted (unsafe types omitted); option-source options are
 * resolved server-side and inlined, and `optionSourceId` / internal ids are
 * stripped so nothing beyond the rendered form is disclosed.
 */
export type PublicPlatformFormSchema = {
  formId: string;
  name: string;
  description: string | null;
  icon: string | null;
  defaultLanguage: string;
  fields: FormFieldDef[];
  layout: FormLayoutBlock[];
  settings: { submitLabel?: string; successMessage?: string };
  captcha: { provider: CaptchaProvider; siteKey: string } | null;
};

export type PublicPlatformFormSubmitBody = {
  values: Record<string, unknown>;
  captchaToken?: string;
  language?: "en" | "ar";
};

export type PublicPlatformFormSubmitResult = {
  outcome: "created" | "updated" | "discarded";
  recordId?: string;
  submissionId?: string;
};

/** Author-facing public state of a platform Form (GET/POST /forms/:formId/public/*). */
export type FormPublicStateDTO = {
  enabled: boolean;
  published: boolean;
  publicUrl: string | null;
  dailySubmissionQuota: number | null;
  /** After switching it on: what visitors will miss. */
  warnings?: string[];
};
