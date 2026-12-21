import type { BaseField } from "./base.js";

/** Why a table field is hidden from anonymous public form visitors. */
export type PublicFormFieldOmissionReason =
  | "hidden"
  | "user"
  | "attachment"
  | "relation_target_type"
  | "relation_many_to_many"
  | "linked_select";

function isRelationConfig(
  config: BaseField["config"],
): config is Extract<BaseField["config"], { type: "relation" }> {
  return config.type === "relation";
}

function isSelectConfig(
  config: BaseField["config"],
): config is Extract<BaseField["config"], { type: "select" | "multi_select" }> {
  return config.type === "select" || config.type === "multi_select";
}

/** When non-null, the field must not appear on the public form or in its submit allowlist. */
export type PublicFormFieldPolicyInput = Pick<BaseField, "type" | "config"> & { hidden?: boolean };

export function publicFormFieldOmissionReason(
  field: PublicFormFieldPolicyInput,
): PublicFormFieldOmissionReason | null {
  if (field.hidden) return "hidden";
  if (field.type === "user") return "user";
  if (field.type === "attachment") return "attachment";
  if (field.type === "relation" && isRelationConfig(field.config)) {
    if (field.config.targetType) return "relation_target_type";
    if (field.config.cardinality === "many_to_many") return "relation_many_to_many";
  }
  if (
    (field.type === "select" || field.type === "multi_select") &&
    isSelectConfig(field.config) &&
    field.config.optionsMode === "linked"
  ) {
    return "linked_select";
  }
  return null;
}

export function isPublicFormFieldVisible(field: PublicFormFieldPolicyInput): boolean {
  return publicFormFieldOmissionReason(field) === null;
}

/** Short explanation for publishers configuring a public data-table form. */
export function publicFormFieldOmissionMessage(reason: PublicFormFieldOmissionReason): string {
  switch (reason) {
    case "hidden":
      return "hidden on this form";
    case "user":
      return "person fields are not shown to visitors";
    case "attachment":
      return "file uploads are not available on public forms";
    case "relation_target_type":
      return "this relation points at projects, tasks or people, which are not shown to visitors";
    case "relation_many_to_many":
      return "many-to-many links cannot be filed by visitors";
    case "linked_select":
      return "options linked to another table are not shown to visitors";
    default: {
      const unhandled: never = reason;
      return unhandled;
    }
  }
}
