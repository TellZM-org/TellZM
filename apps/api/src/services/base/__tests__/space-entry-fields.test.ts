import { describe, it, expect } from "vitest";
import type { BaseField } from "@axon/shared-types";
import {
  defaultEntryFieldIds,
  isDefaultSpaceField,
  permittedEntryFieldIds,
} from "@axon/shared-types";

function field(partial: Partial<BaseField> & { id: string; name: string; type: string }): BaseField {
  return {
    tableId: "t1",
    config: { type: partial.type } as BaseField["config"],
    position: 0,
    isPrimary: false,
    isStale: false,
    isSystem: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    deletedAt: null,
    ...partial,
  } as BaseField;
}

/**
 * Modelled on the real space that produced the bug report: content type
 * "Improvement" declares only [Idea, Title, Description, Impact] while the
 * table also carries space-wide Category / Status / Priority / Assignee.
 */
const FIELDS: BaseField[] = [
  field({ id: "f_idea", name: "Idea", type: "text", isPrimary: true, position: 0 }),
  field({ id: "f_details", name: "Details", type: "rich_text", position: 1 }),
  field({ id: "f_category", name: "Category", type: "select", position: 2 }),
  field({ id: "f_votes", name: "Votes", type: "number", position: 3 }),
  field({ id: "f_status", name: "Status", type: "select", position: 4 }),
  field({ id: "f_title", name: "Title", type: "text", position: 5 }),
  field({ id: "f_desc", name: "Description", type: "rich_text", position: 6 }),
  field({ id: "f_severity", name: "Severity", type: "select", position: 7 }),
  field({ id: "f_assignee", name: "Assignee", type: "user", position: 8 }),
  field({ id: "f_priority", name: "Priority", type: "select", position: 9 }),
  field({ id: "f_impact", name: "Impact", type: "select", position: 15 }),
];

const IMPROVEMENT = { fieldIds: ["f_idea", "f_title", "f_desc", "f_impact"] };

describe("isDefaultSpaceField", () => {
  it("treats the primary field, system fields and attachments as space-wide", () => {
    expect(isDefaultSpaceField(field({ id: "a", name: "Idea", type: "text", isPrimary: true }))).toBe(true);
    expect(isDefaultSpaceField(field({ id: "b", name: "Internal", type: "text", isSystem: true }))).toBe(true);
    expect(isDefaultSpaceField(field({ id: "c", name: "Files", type: "attachment" }))).toBe(true);
  });

  it("treats Category, Tags, status, priority and any user field as space-wide", () => {
    expect(isDefaultSpaceField(field({ id: "a", name: "Category", type: "select" }))).toBe(true);
    expect(isDefaultSpaceField(field({ id: "b", name: "Tags", type: "multi_select" }))).toBe(true);
    expect(isDefaultSpaceField(field({ id: "c", name: "Status", type: "select" }))).toBe(true);
    expect(isDefaultSpaceField(field({ id: "d", name: "Priority", type: "select" }))).toBe(true);
    expect(isDefaultSpaceField(field({ id: "e", name: "Assignee", type: "user" }))).toBe(true);
    expect(isDefaultSpaceField(field({ id: "f", name: "Owner", type: "user" }))).toBe(true);
  });

  it("does not promote an ordinary typed field just because it is a select", () => {
    expect(isDefaultSpaceField(field({ id: "a", name: "Region", type: "select" }))).toBe(false);
    expect(isDefaultSpaceField(field({ id: "b", name: "Estimate", type: "number" }))).toBe(false);
  });

  it("never promotes a deleted field", () => {
    expect(
      isDefaultSpaceField(field({ id: "a", name: "Category", type: "select", deletedAt: new Date().toISOString() })),
    ).toBe(false);
  });

  it("matches status/priority on whole words only, so 'Statutory Basis' is not a status", () => {
    expect(isDefaultSpaceField(field({ id: "a", name: "Statutory Basis", type: "select" }))).toBe(false);
  });
});

describe("defaultEntryFieldIds — what the form shows", () => {
  it("returns null (every field) when no content type is active", () => {
    expect(defaultEntryFieldIds(null, FIELDS)).toBeNull();
  });

  it("shows the declared fields plus the space-wide ones", () => {
    const shown = defaultEntryFieldIds(IMPROVEMENT, FIELDS)!;
    // declared
    expect(shown.has("f_title")).toBe(true);
    expect(shown.has("f_impact")).toBe(true);
    // space-wide, though Improvement never declared them
    expect(shown.has("f_category")).toBe(true);
    expect(shown.has("f_status")).toBe(true);
    expect(shown.has("f_priority")).toBe(true);
    expect(shown.has("f_assignee")).toBe(true);
    // not declared and not space-wide
    expect(shown.has("f_votes")).toBe(false);
  });

  it("drops a declared id whose field has since been deleted", () => {
    const fields = FIELDS.map((f) =>
      f.id === "f_impact" ? { ...f, deletedAt: new Date().toISOString() } : f,
    );
    expect(defaultEntryFieldIds(IMPROVEMENT, fields)!.has("f_impact")).toBe(false);
  });
});

describe("permittedEntryFieldIds — what the API accepts", () => {
  it("accepts Category on Improvement — the exact case that was rejected", () => {
    expect(permittedEntryFieldIds(IMPROVEMENT, FIELDS)!.has("f_category")).toBe(true);
  });

  it("still refuses a field that is neither declared nor space-wide", () => {
    expect(permittedEntryFieldIds(IMPROVEMENT, FIELDS)!.has("f_votes")).toBe(false);
  });

  it("accepts any select the space defines, including an unguessably-named one", () => {
    const fields = [...FIELDS, field({ id: "f_region", name: "Region", type: "select", position: 20 })];
    const permitted = permittedEntryFieldIds(IMPROVEMENT, fields)!;
    expect(permitted.has("f_severity")).toBe(true);
    expect(permitted.has("f_region")).toBe(true);
  });

  it("never accepts a deleted field", () => {
    const fields = FIELDS.map((f) =>
      f.id === "f_category" ? { ...f, deletedAt: new Date().toISOString() } : f,
    );
    expect(permittedEntryFieldIds(IMPROVEMENT, fields)!.has("f_category")).toBe(false);
  });
});

describe("the invariant: everything the form shows, the API accepts", () => {
  // This is the property whose violation caused the bug. A form that renders
  // a field the validator rejects is unusable, so it is asserted across a
  // spread of content-type shapes rather than for one example.
  const CONTENT_TYPES = [
    { name: "declares nothing", ct: { fieldIds: [] } },
    { name: "declares only the primary", ct: { fieldIds: ["f_idea"] } },
    { name: "declares a subset", ct: IMPROVEMENT },
    { name: "declares everything", ct: { fieldIds: FIELDS.map((f) => f.id) } },
    { name: "declares a stale id", ct: { fieldIds: ["f_title", "f_gone"] } },
    { name: "has no fieldIds key at all", ct: {} },
  ];

  for (const { name, ct } of CONTENT_TYPES) {
    it(`holds when the content type ${name}`, () => {
      const shown = defaultEntryFieldIds(ct, FIELDS)!;
      const accepted = permittedEntryFieldIds(ct, FIELDS)!;
      for (const id of shown) {
        expect(accepted.has(id), `form shows ${id} but API would reject it`).toBe(true);
      }
    });
  }

  it("holds for the untyped case, where both are unrestricted", () => {
    expect(defaultEntryFieldIds(null, FIELDS)).toBeNull();
    expect(permittedEntryFieldIds(null, FIELDS)).toBeNull();
  });
});
