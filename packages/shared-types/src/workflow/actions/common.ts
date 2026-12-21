import { z } from "zod";
import { parsePath } from "../placeholders.js";
import { IdSchema } from "../triggers/common.js";

// Shared pieces of the action definitions (spec 080, contracts/catalogue.md "Actions").
//
// Text that accepts placeholders is a template: the schema only bounds its length.
// The save check (R7) parses the placeholders and refuses unknown paths.

/** A short template: titles, subjects, names. */
export const TemplateTextSchema = z.string().min(1).max(1000);

/** A long template: bodies, descriptions, comments, JSON payloads. */
export const LongTemplateSchema = z.string().min(1).max(10_000);

/** A date expression or a date placeholder, for example `{{today + 7d}}` or `{{task.dueDate}}`. */
export const DateTextSchema = z.string().min(1).max(200);

/** A value typed by a field. Text may hold placeholders; the field decides the type at save. */
export const FieldValueSchema = z.union([
  z.string().max(10_000),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.string().max(200)).max(50),
]);

export type FieldValue = z.infer<typeof FieldValueSchema>;

/** Values keyed by field id: between 1 and 100 fields. */
export const FieldValuesSchema = z.record(IdSchema, FieldValueSchema).refine((values) => {
  const count = Object.keys(values).length;
  return count >= 1 && count <= 100;
}, "Give between 1 and 100 field values");

/**
 * A template as words for `describe`: each `{{path}}` becomes "‹path words›", so "{{task.title}}"
 * reads "‹task title›". A date expression ("{{today + 7d}}") keeps its own text.
 */
export function templateWords(text: string): string {
  return text.replace(/\{\{([^{}]*)\}\}/g, (_whole: string, inner: string) => `‹${placeholderWords(inner.trim())}›`);
}

function placeholderWords(inner: string): string {
  if (/^today(\s|$|[+-])/.test(inner)) return inner;
  const words = inner
    .split(/[.[\]"']+/)
    .filter((part) => part !== "")
    .map((part) => part.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/_/g, " ").toLowerCase());
  return words.length === 0 ? "placeholder" : words.join(" ");
}

/** The longest user text `describe` shows; anything longer is cut and ends with "…". */
export const DESCRIBE_MAX_CHARS = 80;

/**
 * User text as `describe` may show it: at most DESCRIBE_MAX_CHARS characters
 * (counted by code point), the last one "…" when cut. `describe` output ends up in
 * the rule list and in notices, so a long comment or body is never copied whole.
 */
export function shortText(text: string): string {
  const characters = Array.from(text);
  if (characters.length <= DESCRIBE_MAX_CHARS) return text;
  return `${characters.slice(0, DESCRIBE_MAX_CHARS - 1).join("")}…`;
}

/**
 * The part of a web address `describe` may show: scheme, host and path. The query
 * string, the fragment and any user name and password are left out, since a key
 * often sits in a query string.
 */
export function describeAddress(url: string): string {
  const withoutQueryOrFragment = url.split(/[?#]/)[0] ?? "";
  const withoutUserInfo = withoutQueryOrFragment.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/]*@/i, "$1");
  return shortText(withoutUserInfo);
}

/** One recipient of a message or a watch. `assignee` and `creator` resolve from the task. */
export const RecipientSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user"), userId: IdSchema }),
  z.object({ kind: z.literal("assignee") }),
  z.object({ kind: z.literal("creator") }),
  z.object({ kind: z.literal("triggering_person") }),
]);

export type Recipient = z.infer<typeof RecipientSchema>;

/** At least one recipient. The limit of 50 is a plain bound on the list, not from the contract. */
export const RecipientsSchema = z.array(RecipientSchema).min(1).max(50);

/** Who a task is assigned to. `unassigned` clears the assignee. */
export const AssigneeTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user"), userId: IdSchema }),
  z.object({ kind: z.literal("creator") }),
  z.object({ kind: z.literal("triggering_person") }),
  z.object({ kind: z.literal("unassigned") }),
]);

export type AssigneeTarget = z.infer<typeof AssigneeTargetSchema>;

/** Members for round-robin assignment: 2 to 50 distinct ids. */
export const UserIdsSchema = z
  .array(IdSchema)
  .min(2)
  .max(50)
  .refine((ids) => new Set(ids).size === ids.length, "Each member can appear only once");

/** A response path for `http.request`, in the placeholder path grammar (`items[0].name`). */
export const ResponsePathSchema = z
  .string()
  .min(1)
  .max(200)
  .refine((path) => parsePath(path) !== null, "Use a path such as items[0].name");

/** Words for a list of recipients, for `describe`. */
export function recipientWords(recipients: readonly Recipient[]): string {
  return joinWords(
    recipients.map((recipient): string => {
      switch (recipient.kind) {
        case "user":
          return "a chosen member";
        case "assignee":
          return "the assignee";
        case "creator":
          return "the creator";
        case "triggering_person":
          return "the person who made the change";
      }
    }),
  );
}

/** Words for an assignment target, for `describe`. */
export function assigneeWords(target: AssigneeTarget): string {
  switch (target.kind) {
    case "user":
      return "a chosen member";
    case "creator":
      return "the creator";
    case "triggering_person":
      return "the person who made the change";
    case "unassigned":
      return "nobody";
  }
}

/** A field value as plain words, for `describe`. */
export function valueWords(value: FieldValue): string {
  if (value === null) return "nothing";
  if (Array.isArray(value)) return value.join(", ");
  return String(value);
}

function joinWords(words: readonly string[]): string {
  if (words.length <= 1) return words.join("");
  const last = words[words.length - 1] ?? "";
  return `${words.slice(0, -1).join(", ")} and ${last}`;
}
