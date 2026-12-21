import { z } from "zod";

// The config shapes the action modules read (spec 080, contracts/catalogue.md). They mirror
// the catalogue's schemas in packages/shared-types/src/workflow/actions. The runner has already
// parsed each config with the catalogue schema; a module parses again so each value is typed
// without a cast. A config that fails here is a failed step ("This step's settings are not valid").

export const IdSchema = z.string().min(1).max(64);
export const StatusSchema = z.string().min(1).max(64);
export const PrioritySchema = z.enum(["URGENT", "HIGH", "MEDIUM", "LOW", "NONE"]);
export const DateTextSchema = z.string().min(1).max(200);
export const TemplateTextSchema = z.string().min(1).max(1000);
export const LongTemplateSchema = z.string().min(1).max(10_000);

export const RecipientSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user"), userId: IdSchema }),
  z.object({ kind: z.literal("assignee") }),
  z.object({ kind: z.literal("creator") }),
  z.object({ kind: z.literal("triggering_person") }),
]);
export type Recipient = z.infer<typeof RecipientSchema>;
export const RecipientsSchema = z.array(RecipientSchema).min(1).max(50);

export const AssigneeTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user"), userId: IdSchema }),
  z.object({ kind: z.literal("creator") }),
  z.object({ kind: z.literal("triggering_person") }),
  z.object({ kind: z.literal("unassigned") }),
]);
export type AssigneeTarget = z.infer<typeof AssigneeTargetSchema>;

/** The parsed config, or null when it does not match the schema. */
export function readConfig<T extends z.ZodTypeAny>(schema: T, config: unknown): z.output<T> | null {
  const parsed = schema.safeParse(config);
  return parsed.success ? parsed.data : null;
}

export const SETTINGS_INVALID = "This step's settings are not valid";
