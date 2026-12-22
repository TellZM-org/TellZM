import { z } from "zod";
import { updateOf } from "./update-of.js";
import { storedFileAddressSchema } from "./file-url.js";

// ─── Process Guidance (per-task) ─────────────────────────────

export const TemplateLinkSchema = z.object({
  label: z.string().min(1).max(120),
  url: storedFileAddressSchema.pipe(z.string().max(2000)),
});

export const ProcessGuidanceSchema = z.object({
  recipe: z.unknown().nullable().optional(),       // Tiptap JSON
  quickNotes: z.unknown().nullable().optional(),   // Tiptap JSON
  templateLinks: z.array(TemplateLinkSchema).optional(),
  decisionTree: z
    .object({
      branches: z.array(
        z.object({
          id: z.string(),
          label: z.string(),
          itemIds: z.array(z.string()),
        }),
      ),
    })
    .nullable()
    .optional(),
});

export type ProcessGuidance = z.infer<typeof ProcessGuidanceSchema>;
export type TemplateLink = z.infer<typeof TemplateLinkSchema>;

export const UpdateProcessGuidanceSchema = ProcessGuidanceSchema;
export type UpdateProcessGuidanceInput = z.infer<typeof UpdateProcessGuidanceSchema>;

// ─── Checklist extensions ────────────────────────────────────

export const ChecklistConditionalRuleSchema = z.object({
  dependsOn: z.string(),
  operator: z.enum(["CHECKED", "UNCHECKED"]),
});
export type ChecklistConditionalRule = z.infer<typeof ChecklistConditionalRuleSchema>;

// Extension to existing CreateChecklistItemInput / UpdateChecklistItemInput
export const ChecklistMandatoryPatchSchema = z.object({
  mandatory: z.boolean().optional(),
  conditionalRule: ChecklistConditionalRuleSchema.nullable().optional(),
});

// ─── Process Templates (used by US2) ─────────────────────────

export const ProcessCadenceEnum = z.enum([
  "AD_HOC",
  "DAILY",
  "WEEKLY",
  "MONTHLY",
  "EVENT_TRIGGERED",
  "FIXED_TURNAROUND",
]);
export type ProcessCadence = z.infer<typeof ProcessCadenceEnum>;

export const CreateProcessTemplateSchema = z.object({
  projectId: z.string().min(1),
  cadence: ProcessCadenceEnum.default("AD_HOC"),
  cadenceFreeText: z.string().max(200).optional(),
  ownerTeamId: z.string().min(1),
  responsibleUserId: z.string().min(1),
  slaHours: z.number().int().min(1).max(100000),
});
export type CreateProcessTemplateInput = z.infer<typeof CreateProcessTemplateSchema>;

export const UpdateProcessTemplateSchema = updateOf(CreateProcessTemplateSchema).extend({
  archivedAt: z.string().nullable().optional(),
  // Optional Company assignment (filter tag, not access gate) — see spec §6
  assignedToCompanyId: z.string().nullable().optional(),
});
export type UpdateProcessTemplateInput = z.infer<typeof UpdateProcessTemplateSchema>;

// ─── Error logging ───────────────────────────────────────────

export const ErrorReasonCategoryEnum = z.enum([
  "MISSING_STEP",
  "UNCLEAR_GUIDANCE",
  "WRONG_TEMPLATE",
  "DEPENDENCY_FAILED",
  "EXTERNAL_DELAY",
]);
export type ErrorReasonCategory = z.infer<typeof ErrorReasonCategoryEnum>;

export const ReopenTaskSchema = z.object({
  reasonCategory: ErrorReasonCategoryEnum.optional(),
  reasonNote: z.string().max(1000).optional(),
});
export type ReopenTaskInput = z.infer<typeof ReopenTaskSchema>;

// ─── Mandatory-blocked completion error envelope ─────────────

export type ChecklistBlockedDetails = {
  blockingItems: Array<{ id: string; title: string; sortOrder: number }>;
};
