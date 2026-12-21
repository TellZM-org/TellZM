import type { BaseField, ContentTypeFieldOverride, FieldTypeConfig } from "@axon/shared-types";
import { defaultEntryFieldIds, isDefaultSpaceField } from "@axon/shared-types";

export { isDefaultSpaceField };

/**
 * Compute the field set visible on an entry form. When no content type is
 * active, returns null (meaning "show every non-deleted field").
 *
 * Delegates to the shared rule in `@axon/shared-types` rather than deciding
 * locally. The API validates writes with `permittedEntryFieldIds` from the
 * same module, and the two must agree — when this logic lived here on its own,
 * the form rendered a Category field on a content type that did not declare
 * it and the API then rejected the value with FIELD_NOT_IN_CONTENT_TYPE.
 */
export function visibleFieldIdsFor(
  contentType: { fieldIds?: string[] } | null | undefined,
  fields: BaseField[],
): Set<string> | null {
  return defaultEntryFieldIds(contentType, fields);
}

/**
 * Layer a content type's per-field override onto a base field. Currently
 * only select / multi_select inline overrides are merged client-side; a
 * linked-table override is preserved on the field config but the FE does
 * not yet resolve its options on demand. Callers should treat linked
 * overrides as informational for now.
 */
export function applyContentTypeOverride(
  field: BaseField,
  overrides: Record<string, ContentTypeFieldOverride> | undefined,
): BaseField {
  if (!overrides) return field;
  const ov = overrides[field.id];
  if (!ov) return field;
  if (field.type !== "select" && field.type !== "multi_select") return field;

  const baseCfg = field.config as Record<string, unknown>;
  const mode: "inline" | "linked" = ov.optionsMode ?? (ov.sourceTableId ? "linked" : "inline");

  if (mode === "inline") {
    const nextCfg = {
      ...baseCfg,
      type: field.type,
      options: ov.options ?? [],
      optionsMode: "inline" as const,
      // Drop link fields when overriding to inline so the CellEditor doesn't
      // get confused about which mode is active.
      sourceTableId: undefined,
      sourceLabelFieldId: undefined,
    };
    return { ...field, config: nextCfg as unknown as FieldTypeConfig };
  }

  // Linked override — keep stored link config; the FE renders the field
  // unchanged for now. (Server-side resolution per content type is the
  // next step if this becomes important.)
  const nextCfg = {
    ...baseCfg,
    type: field.type,
    optionsMode: "linked" as const,
    sourceTableId: ov.sourceTableId,
    sourceLabelFieldId: ov.sourceLabelFieldId,
  };
  return { ...field, config: nextCfg as unknown as FieldTypeConfig };
}
