import { workflowV2 } from "@axon/shared-types";

// The condition of an app wire (spec 056), checked when the wire is saved and again when it runs
// (spec 080 fix round 21a). One check for both, so a condition the editor accepts is one the worker
// can evaluate.
//
// No condition is null, absent, or an empty object: it is stored as null and the wire always runs.
// Anything else must pass the condition-group schema and the group checks (unique condition ids, the
// count cap).

export type WireConditionCheck =
  | { ok: true; group: workflowV2.ConditionGroup | null }
  | { ok: false; message: string };

/** Whether a stored or submitted condition means "no condition". */
export function isNoCondition(raw: unknown): boolean {
  if (raw === undefined || raw === null) return true;
  return typeof raw === "object" && !Array.isArray(raw) && Object.keys(raw).length === 0;
}

/** Checks a submitted or stored wire condition. `group` is null when there is no condition. */
export function checkWireCondition(raw: unknown): WireConditionCheck {
  if (isNoCondition(raw)) return { ok: true, group: null };

  const parsed = workflowV2.ConditionGroupSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue !== undefined && issue.path.length > 0 ? ` at ${issue.path.join(".")}` : "";
    return { ok: false, message: `condition is not valid${where}: ${issue?.message ?? "wrong shape"}` };
  }

  const problem = workflowV2.groupProblems(parsed.data)[0];
  if (problem !== undefined) {
    return { ok: false, message: `condition is not valid: ${problem.problem}` };
  }
  return { ok: true, group: parsed.data };
}
