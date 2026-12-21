import { workflowV2 } from "@axon/shared-types";

// Client checks of a settings form (spec 080, T049). The configSchema is the source
// of truth: its issues are mapped to the field whose key they name. On top of it
// come the checks the schema cannot make alone: a required field left empty, a
// placeholder the trigger does not offer, and a date expression the shared parser
// refuses. The API repeats the authoritative checks on save.

type Definition = workflowV2.TriggerDefinition | workflowV2.ActionDefinition;

export type Problems = {
  /** The first problem of each field, by key. */
  byKey: Record<string, string>;
  /** Problems that name no field of the form. */
  form: string[];
};

const DATE_HINT = "Use today, today + 7d, today - 2w or today + 1m, or a placeholder such as {{task.dueDate}}";

/** A value the user has not filled in. */
export function isEmptyValue(value: unknown): boolean {
  if (value === undefined || value === null || value === "") return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.keys(value).length === 0;
  return false;
}

/** The problem with one template text, given the paths the trigger offers; undefined when it is valid. */
function templateProblem(text: string, paths: readonly string[]): string | undefined {
  const result = workflowV2.validateTemplate(text, [...paths, ...workflowV2.COMMON_PLACEHOLDER_PATHS]);
  if (result.ok) return undefined;
  const [unknown] = result.unknown;
  if (unknown !== undefined) return `Unknown placeholder ${unknown}`;
  return `Not a date: ${result.badDates[0] ?? ""}`;
}

/** The problem with a date expression or a date placeholder; `paths` undefined means placeholders are not checked. */
function dateProblem(text: string, paths: readonly string[] | undefined): string | undefined {
  if (text.includes("{{")) return paths === undefined ? undefined : templateProblem(text, paths);
  return workflowV2.parseDateExpression(text) === null ? DATE_HINT : undefined;
}

/** The texts a field holds that accept placeholders: the text itself, or the values of a key-value field. */
function templateTexts(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return Object.values(value).filter((item): item is string => typeof item === "string");
  }
  return [];
}

function fieldProblem(
  field: workflowV2.FieldDescriptor,
  value: unknown,
  paths: readonly string[] | undefined,
): string | undefined {
  if (field.kind === "dateExpression") {
    return typeof value === "string" && value !== "" ? dateProblem(value, paths) : undefined;
  }
  if (paths === undefined || !workflowV2.isTemplatedField(field)) return undefined;
  for (const text of templateTexts(value)) {
    const problem = templateProblem(text, paths);
    if (problem !== undefined) return problem;
  }
  return undefined;
}

/**
 * The problems of a config as it stands. `paths` are the placeholder paths the
 * trigger offers plus the steps before this one; undefined skips the placeholder check.
 */
export function clientProblems(
  definition: Definition,
  value: Record<string, unknown>,
  paths: readonly string[] | undefined,
): Problems {
  const byKey: Record<string, string> = {};
  const form: string[] = [];
  const keys = new Set(definition.configFields.map((field) => field.key));
  const note = (key: string, message: string): void => {
    if (byKey[key] === undefined) byKey[key] = message;
  };

  for (const field of definition.configFields) {
    if (field.required && isEmptyValue(value[field.key])) note(field.key, "Required");
  }

  const parsed = definition.configSchema.safeParse(value);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const [head] = issue.path;
      if (typeof head === "string" && keys.has(head)) note(head, issue.message);
      else if (!form.includes(issue.message)) form.push(issue.message);
    }
  }

  for (const field of definition.configFields) {
    if (byKey[field.key] !== undefined) continue;
    const problem = fieldProblem(field, value[field.key], paths);
    if (problem !== undefined) byKey[field.key] = problem;
  }

  return { byKey, form };
}
