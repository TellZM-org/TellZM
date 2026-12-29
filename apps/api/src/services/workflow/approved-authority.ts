// The authority an approved elevated step runs with (spec 080, R6). A workflow step the owner could not
// do on their own runs once an admin has approved it; the runner then passes this to the module, and the
// module passes it to the service it calls. A service given it skips ONLY the user's capability and
// permission checks. Every workspace boundary, existence, validation and demo-sandbox check still runs.
//
// This file has no imports, so services can take the type without depending on the action registry.

export type ApprovedAuthority = { kind: "approved-workflow"; approvalId: string };

/** What to ask for a write: the right, or only that the thing is open to the owner when an admin approved the step. */
export function unlessApproved<Right extends string>(right: Right, authority: ApprovedAuthority | undefined): Right | "take_part" {
  return authority === undefined ? right : "take_part";
}
