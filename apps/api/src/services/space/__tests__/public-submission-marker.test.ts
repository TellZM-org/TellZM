// 062 FR-007a — the public-submission marker travels with the creator.
//
// `attachEntryPeopleNames` is pure, so these need no database. That matters:
// this is the requirement most likely to be broken by a future change, and a
// test that runs in milliseconds is one nobody is tempted to skip.
import { describe, it, expect } from "vitest";
import {
  attachEntryPeopleNames,
  type AssigneeLookup,
  type EnrichedRecord,
} from "../space-entry-community.service.js";

const emptyLookup: AssigneeLookup = {
  names: new Map(),
  assigneeFieldId: null,
  userFieldIds: [],
};

const lookupWith = (id: string, name: string): AssigneeLookup => ({
  names: new Map([[id, { name, email: `${name}@local` }]]),
  assigneeFieldId: null,
  userFieldIds: [],
});

function entry(overrides: Partial<EnrichedRecord> = {}): EnrichedRecord {
  return {
    id: "rec1",
    sourceRef: { kind: "custom", id: "tbl1" },
    values: { f1: "hello" },
    isReadOnly: false,
    createdById: "user1",
    sourceType: null,
    sourceEntityId: null,
    sourceEntityName: null,
    createdAt: "2026-08-05T00:00:00.000Z",
    updatedAt: "2026-08-05T00:00:00.000Z",
    ...overrides,
  } as EnrichedRecord;
}

describe("062 public-submission marker", () => {
  it("marks an entry that came from a public form", () => {
    const out = attachEntryPeopleNames(
      [entry({ sourceType: "form_view", sourceEntityId: "view1", sourceEntityName: "Report a bug" })],
      lookupWith("user1", "Ada"),
    );
    expect(out[0]?.values["__publicSubmission"]).toEqual({ formName: "Report a bug" });
  });

  it("leaves a member-created entry unmarked (US2 scenario 3)", () => {
    const out = attachEntryPeopleNames([entry()], lookupWith("user1", "Ada"));
    expect(out[0]?.values["__publicSubmission"]).toBeUndefined();
  });

  it("marks alongside the creator, not instead of it (FR-007)", () => {
    // Both must be present: the publisher IS the creator, and the marker is the
    // only thing distinguishing this from work they did themselves.
    const out = attachEntryPeopleNames(
      [entry({ sourceType: "form_view", sourceEntityName: "Signup" })],
      lookupWith("user1", "Ada"),
    );
    expect(out[0]?.values["__createdByName"]).toBe("Ada");
    expect(out[0]?.values["__publicSubmission"]).toEqual({ formName: "Signup" });
  });

  it("survives the creator being unresolvable (deleted publisher)", () => {
    // The early return for "no names resolved" must not take the marker with
    // it — that would silently drop the only signal that a stranger filed this.
    const out = attachEntryPeopleNames(
      [entry({ sourceType: "form_view", sourceEntityName: "Report a bug" })],
      emptyLookup,
    );
    expect(out[0]?.values["__createdByName"]).toBeUndefined();
    expect(out[0]?.values["__publicSubmission"]).toEqual({ formName: "Report a bug" });
  });

  it("tolerates a form whose name was never recorded", () => {
    const out = attachEntryPeopleNames(
      [entry({ sourceType: "form_view", sourceEntityName: null })],
      emptyLookup,
    );
    expect(out[0]?.values["__publicSubmission"]).toEqual({ formName: null });
  });

  it("does not mark entries from other origins (csv import, page, project)", () => {
    const out = attachEntryPeopleNames(
      [entry({ sourceType: "page", sourceEntityName: "Some page" })],
      emptyLookup,
    );
    expect(out[0]?.values["__publicSubmission"]).toBeUndefined();
  });
});
