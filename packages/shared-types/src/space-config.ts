import { z } from "zod";
import type { BaseViewType } from "./base.js";

const VIEW_TYPES = [
  "list",
  "table",
  "kanban",
  "calendar",
  "timeline",
  "form",
  "pivot",
] as const satisfies readonly BaseViewType[];

/**
 * Per-space presentation and behaviour.
 *
 * Every field is optional in storage and total after `resolveSpaceBehaviour`,
 * so no consumer writes `?? "Entry"` at a call site — one place decides what an
 * unconfigured space looks like.
 */
export const SpaceBehaviourConfigSchema = z.object({
  /** Singular name for one item — "Campaign", "Feature", "Post". */
  itemNoun: z.string().min(1).max(40).optional(),
  /**
   * Plural form. Deliberately not derived: "Story"→"Stories" and
   * "Brief"→"Briefs" do not share a rule, and a wrong guess is visible on
   * every screen in the space.
   */
  itemNounPlural: z.string().min(1).max(40).optional(),
  /** Which view types this space offers. Narrows the saved-view picker. */
  enabledViewTypes: z.array(z.enum(VIEW_TYPES)).min(1).optional(),
  /** Fields that must be non-empty to create an entry. */
  requiredFieldIds: z.array(z.string().min(1)).optional(),
  /** Default filter values applied when a member first opens the space (before
   *  they change any filter). Empty/absent means "show everything".
   *  `fields` maps a select field id → default option ids; `typeIds` are
   *  default content-type ids. `.catch(undefined)` so a stale/older shape
   *  (e.g. the earlier `statusIds`/`priorityIds` form) degrades to "no
   *  defaults" instead of failing the whole config parse. */
  defaultFilters: z
    .object({
      fields: z.record(z.string(), z.array(z.string())).optional(),
      typeIds: z.array(z.string()).optional(),
      dates: z
        .record(z.string(), z.object({ from: z.string().optional(), to: z.string().optional() }))
        .optional(),
      negate: z.record(z.string(), z.boolean()).optional(),
    })
    .optional()
    .catch(undefined),
});

export type SpaceBehaviourConfigInput = z.infer<typeof SpaceBehaviourConfigSchema>;

export type SpaceBehaviourConfig = {
  itemNoun: string;
  itemNounPlural: string;
  enabledViewTypes: BaseViewType[];
  requiredFieldIds: string[];
  defaultFilters?: {
    fields: Record<string, string[]>;
    typeIds: string[];
    dates?: Record<string, { from?: string; to?: string }>;
    negate?: Record<string, boolean>;
  };
};

/** What an unconfigured space looks like — today's wording, full view choice. */
export const DEFAULT_SPACE_BEHAVIOUR: SpaceBehaviourConfig = {
  itemNoun: "Entry",
  itemNounPlural: "Entries",
  enabledViewTypes: [...VIEW_TYPES],
  requiredFieldIds: [],
};

/**
 * Merge stored config over the defaults.
 *
 * Malformed config resolves to defaults rather than throwing. The column is
 * free-form JSON that a bad write or an older shape could corrupt, and a space
 * that renders generically is far better than a space that 500s.
 */
export function resolveSpaceBehaviour(stored: unknown): SpaceBehaviourConfig {
  const parsed = SpaceBehaviourConfigSchema.safeParse(stored ?? {});
  if (!parsed.success) return { ...DEFAULT_SPACE_BEHAVIOUR };
  const c = parsed.data;
  return {
    itemNoun: c.itemNoun ?? DEFAULT_SPACE_BEHAVIOUR.itemNoun,
    itemNounPlural: c.itemNounPlural ?? DEFAULT_SPACE_BEHAVIOUR.itemNounPlural,
    enabledViewTypes: c.enabledViewTypes
      ? [...c.enabledViewTypes]
      : [...DEFAULT_SPACE_BEHAVIOUR.enabledViewTypes],
    requiredFieldIds: c.requiredFieldIds
      ? [...c.requiredFieldIds]
      : [...DEFAULT_SPACE_BEHAVIOUR.requiredFieldIds],
    ...(c.defaultFilters
      ? {
          defaultFilters: {
            fields: c.defaultFilters.fields ?? {},
            typeIds: c.defaultFilters.typeIds ?? [],
          },
        }
      : {}),
  };
}
