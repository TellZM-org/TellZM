import { describe, expect, it } from "vitest";
import { CAPABILITY_SCOPES, type ProjectScope } from "@axon/shared-types";
import { decideOpenProjects, mayHaveAssignedTasks, type ProjectFacts } from "../decide.js";

function facts(over: Partial<ProjectFacts> = {}): ProjectFacts {
  return {
    isWorkspaceOwner: false,
    scope: "none",
    memberOf: new Set(["mine"]),
    teammatesMemberOf: new Set(["theirs"]),
    grants: { all: false, projectIds: new Set(["granted"]) },
    ...over,
  };
}

describe("the table of the contract", () => {
  const expected: Record<ProjectScope, string[] | "all"> = {
    none: ["granted"],
    own: ["granted", "mine"],
    team: ["granted", "mine", "theirs"],
    workspace: "all",
  };
  for (const scope of CAPABILITY_SCOPES) {
    it(`setting ${scope}`, () => {
      const wanted = expected[scope];
      expect(decideOpenProjects(facts({ scope }))).toEqual(wanted === "all" ? { all: true } : { all: false, projectIds: wanted });
    });
    it(`setting ${scope}: the owner of the workspace and a grant for all open everything`, () => {
      expect(decideOpenProjects(facts({ scope, isWorkspaceOwner: true }))).toEqual({ all: true });
      expect(decideOpenProjects(facts({ scope, grants: { all: true, projectIds: new Set() } }))).toEqual({ all: true });
    });
  }
});

it("without anything, nothing is open", () => {
  const nothing = facts({ scope: "team", memberOf: new Set(), teammatesMemberOf: new Set(), grants: { all: false, projectIds: new Set() } });
  expect(decideOpenProjects(nothing)).toEqual({ all: false, projectIds: [] });
});

it("names a project once, in a fixed order", () => {
  const same = facts({ scope: "team", memberOf: new Set(["b", "a"]), teammatesMemberOf: new Set(["a"]), grants: { all: false, projectIds: new Set(["b"]) } });
  expect(decideOpenProjects(same)).toEqual({ all: false, projectIds: ["a", "b"] });
});

it("an assignment opens a task for every setting except none", () => {
  expect(CAPABILITY_SCOPES.map((scope) => mayHaveAssignedTasks(facts({ scope })))).toEqual([false, true, true, true]);
  expect(mayHaveAssignedTasks(facts({ scope: "none", isWorkspaceOwner: true }))).toBe(true);
  // A grant opens projects, not assigned tasks elsewhere.
  expect(mayHaveAssignedTasks(facts({ scope: "none" }))).toBe(false);
});
