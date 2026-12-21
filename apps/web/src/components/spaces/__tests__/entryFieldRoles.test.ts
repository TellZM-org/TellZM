import { describe, it, expect } from "vitest";
import { resolveEntryFieldRoles } from "../entryFieldRoles";
import type { BaseField } from "@axon/shared-types";

const f = (id: string, name: string, type: string): BaseField =>
  ({ id, tableId: "t", name, type, config: { type }, position: 0,
     isPrimary: false, isStale: false, isSystem: false,
     createdAt: "", updatedAt: "", deletedAt: null } as BaseField);

describe("resolveEntryFieldRoles", () => {
  it("takes a select named Status and the first user as assignee", () => {
    const r = resolveEntryFieldRoles(
      [f("a", "Title", "text"), f("b", "Status", "select"), f("c", "Owner", "user")],
      null,
    );
    expect(r.status?.id).toBe("b");
    expect(r.assignee?.id).toBe("c");
  });

  it("resolves status/priority by NAME regardless of field order", () => {
    // Regression: the Tellzm space orders Priority (pos 2) before Status
    // (pos 4). Resolving by position bound the Status filter to Priority.
    const r = resolveEntryFieldRoles(
      [f("prio", "Priority", "select"), f("stat", "Status", "select")],
      null,
    );
    expect(r.status?.id).toBe("stat");
    expect(r.priority?.id).toBe("prio");
  });

  it("honours the space's designated status field over name and position", () => {
    const r = resolveEntryFieldRoles(
      [f("sev", "Severity", "select"), f("state", "State", "select")],
      null,
      "state",
    );
    expect(r.status?.id).toBe("state");
    // priority is the first *other* select once status is claimed
    expect(r.priority?.id).toBe("sev");
  });

  it("treats a select called State as the status", () => {
    const r = resolveEntryFieldRoles([f("z", "State", "select")], null);
    expect(r.status?.id).toBe("z");
  });

  it("falls back to the first select as status when nothing else matches", () => {
    const r = resolveEntryFieldRoles(
      [f("a", "Category", "select"), f("b", "Region", "select")],
      null,
    );
    expect(r.status?.id).toBe("a");
    expect(r.priority?.id).toBe("b");
  });

  it("only considers fields the content type declares", () => {
    const ct = { id: "ct", spaceId: "s", name: "Bug", icon: null, color: null,
      fieldIds: ["b"], fieldOverrides: {}, sortOrder: 0 };
    const r = resolveEntryFieldRoles(
      [f("a", "Status", "select"), f("b", "State", "select")],
      ct as never,
    );
    expect(r.status?.id).toBe("b");
  });

  it("returns nulls when the space has no such fields", () => {
    const r = resolveEntryFieldRoles([f("a", "Title", "text")], null);
    expect(r.status).toBeNull();
    expect(r.assignee).toBeNull();
    expect(r.priority).toBeNull();
  });

  it("skips deleted fields", () => {
    const del = { ...f("d", "Status", "select"), deletedAt: "2026-01-01" } as BaseField;
    const r = resolveEntryFieldRoles([del, f("e", "State", "select")], null);
    expect(r.status?.id).toBe("e");
  });

  it("ignores a designated status id that points at a non-select or missing field", () => {
    const r = resolveEntryFieldRoles(
      [f("s", "Status", "select"), f("n", "Estimate", "number")],
      null,
      "n",
    );
    expect(r.status?.id).toBe("s");
  });
});
