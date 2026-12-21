import type { BaseField } from "./base.js";

/**
 * Which fields a space entry may carry, given its content type.
 *
 * This module exists because the answer used to be computed twice — once in
 * the web create form (to decide what to render) and once in the API record
 * validator (to decide what to accept) — and the two implementations
 * disagreed. The form rendered a space-wide field such as Category on a
 * content type that did not declare it, the API rejected the very value the
 * form had just collected, and creating an entry failed with
 * FIELD_NOT_IN_CONTENT_TYPE.
 *
 * The two questions are genuinely different and deliberately kept separate:
 *
 *   - `defaultEntryFieldIds` — what the form SHOWS. Narrow, so a content type
 *     stays a meaningful piece of configuration.
 *   - `permittedEntryFieldIds` — what the API ACCEPTS. Wider, because
 *     over-accepting is harmless while wrongly rejecting is a broken form.
 *
 * The invariant that must never break again is `shown ⊆ accepted`. It is
 * asserted directly in the test suite for arbitrary field/content-type shapes.
 */

type ContentTypeLike = { fieldIds?: string[] } | null | undefined;

const STATUS_NAME = /\b(status|state|stage)\b/i;
const PRIORITY_NAME = /\b(priority|urgency|severity|impact)\b/i;
const CATEGORY_NAME = /categor/i;
const TAG_NAME = /tag/i;

/** A live (non-deleted) field. Deleted fields are never shown nor accepted. */
function isLive(field: BaseField): boolean {
  return !field.deletedAt;
}

/**
 * Fields that belong on every entry form regardless of content type.
 *
 * The primary field identifies the entry, system fields are machinery, and an
 * attachment is meaningful on a question, an announcement, and a bug report
 * alike. Category and Tags are space-level concepts — `Space.categories` and
 * `Space.tags` are columns on the space itself, mirrored down onto a field —
 * so gating them behind a content type contradicts where they actually live.
 *
 * Status, priority and assignee join them: those three are the universal
 * work-tracking chips, and an entry of any type can be triaged, ranked and
 * assigned. Matching is by name with a type guard rather than by ordinal
 * position among selects, which misfires badly on a space with five of them.
 */
export function isDefaultSpaceField(field: BaseField): boolean {
  if (!isLive(field)) return false;
  if (field.isPrimary) return true;
  if (field.isSystem) return true;
  if (field.type === "attachment") return true;
  // Any user-typed field is an assignee-shaped field. There is no sensible
  // reading of "assignable" that depends on the content type.
  if (field.type === "user") return true;

  const name = field.name;
  if (CATEGORY_NAME.test(name)) return true;
  if (TAG_NAME.test(name)) return true;
  if ((field.type === "select" || field.type === "multi_select") &&
      (STATUS_NAME.test(name) || PRIORITY_NAME.test(name))) {
    return true;
  }
  return false;
}

/**
 * The field set an entry form SHOWS for a content type.
 *
 * Returns null when no content type is active, meaning "every live field" —
 * an untyped entry predates content types and must keep working.
 */
export function defaultEntryFieldIds(
  contentType: ContentTypeLike,
  fields: BaseField[],
): Set<string> | null {
  if (!contentType) return null;
  const ids = new Set<string>();
  const live = new Set(fields.filter(isLive).map((f) => f.id));
  // A declared id whose field has since been deleted is dropped rather than
  // trusted: content type fieldIds are not cleaned up when a field goes away.
  for (const id of contentType.fieldIds ?? []) {
    if (live.has(id)) ids.add(id);
  }
  for (const f of fields) {
    if (isDefaultSpaceField(f)) ids.add(f.id);
  }
  return ids;
}

/**
 * The field set the API ACCEPTS on an entry of this content type.
 *
 * Everything the form shows, plus every select / multi_select the space
 * defines. The extra breadth is deliberate: select fields are the lightweight
 * metadata chips people expect to set on anything, they carry their own
 * option-level validation, and a space that renames its status field to
 * something unguessable should still be able to store it rather than hitting
 * a hard rejection. Content types remain meaningful because they still drive
 * what the form renders.
 */
export function permittedEntryFieldIds(
  contentType: ContentTypeLike,
  fields: BaseField[],
): Set<string> | null {
  const shown = defaultEntryFieldIds(contentType, fields);
  if (!shown) return null;
  const ids = new Set(shown);
  for (const f of fields) {
    if (!isLive(f)) continue;
    if (f.type === "select" || f.type === "multi_select") ids.add(f.id);
  }
  return ids;
}

/**
 * The field a space uses as its status, or null.
 *
 * Shared so the automation emitter and the space-wide field rules cannot drift
 * apart: a field that counts as "the status" for `isDefaultSpaceField` is the
 * same one `space_entry.status_changed` watches. Type-guarded, because a text
 * field named "Status Notes" is prose, not a lifecycle.
 */
export function resolveStatusField(fields: BaseField[]): BaseField | null {
  return (
    fields.find(
      (f) =>
        isLive(f) &&
        (f.type === "select" || f.type === "multi_select") &&
        STATUS_NAME.test(f.name),
    ) ?? null
  );
}
