/**
 * Run with:  npx tsx --test apps/web/src/components/spaces/__tests__/savedViewTypes.test.ts
 * Uses node:test so apps/web needs no test-runner dependency.
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { BaseField } from "@axon/shared-types";
import {
  SPACE_VIEW_TYPES,
  typeConfigFor,
  creatableViewTypes,
  offeredViewTypes,
} from "../savedViewTypes.js";

function field(id: string, name: string, type: string, deleted = false): BaseField {
  return {
    id,
    tableId: "t1",
    name,
    type,
    config: { type } as BaseField["config"],
    position: 0,
    isPrimary: false,
    deletedAt: deleted ? new Date().toISOString() : null,
  } as BaseField;
}

const RICH_FIELDS: BaseField[] = [
  field("f_title", "Title", "text"),
  field("f_status", "Status", "select"),
  field("f_due", "Due Date", "date"),
];

const BARE_FIELDS: BaseField[] = [field("f_title", "Title", "text")];

test("a space can create every view type the engine renders", () => {
  // ViewRenderer dispatches these seven; offering fewer would hide capability
  // that already exists.
  assert.deepEqual(
    [...SPACE_VIEW_TYPES].sort(),
    ["calendar", "form", "kanban", "list", "pivot", "table", "timeline"].sort(),
  );
});

test("list stays first so an unselected space renders as it does today", () => {
  assert.equal(SPACE_VIEW_TYPES[0], "list");
});

test("each buildable type gets a typeConfig whose discriminant matches the type", () => {
  // BaseViewConfig.typeConfig is a discriminated union — a mismatched
  // discriminant makes ViewRenderer fall through and render nothing.
  for (const t of SPACE_VIEW_TYPES) {
    const cfg = typeConfigFor(t, RICH_FIELDS);
    assert.ok(cfg, `${t} should be buildable with a select and a date field`);
    assert.equal(cfg.type, t, `typeConfig for ${t} must be {type:"${t}"}`);
  }
});

test("kanban picks a select field to group by", () => {
  const cfg = typeConfigFor("kanban", RICH_FIELDS);
  assert.equal(cfg?.type === "kanban" && cfg.groupByFieldId, "f_status");
});

test("calendar and timeline pick a date field", () => {
  const cal = typeConfigFor("calendar", RICH_FIELDS);
  assert.equal(cal?.type === "calendar" && cal.dateFieldId, "f_due");
  const tl = typeConfigFor("timeline", RICH_FIELDS);
  assert.equal(tl?.type === "timeline" && tl.startFieldId, "f_due");
});

test("types whose required field is absent are NOT buildable", () => {
  // A kanban with no group-by field is not an empty board, it is an invalid
  // one — ViewTypeConfig makes groupByFieldId required. Returning null lets
  // the caller disable the option rather than create a view that cannot render.
  assert.equal(typeConfigFor("kanban", BARE_FIELDS), null);
  assert.equal(typeConfigFor("calendar", BARE_FIELDS), null);
  assert.equal(typeConfigFor("timeline", BARE_FIELDS), null);
  assert.equal(typeConfigFor("pivot", BARE_FIELDS), null);
});

test("list, table and form are always buildable", () => {
  for (const t of ["list", "table", "form"] as const) {
    assert.ok(typeConfigFor(t, BARE_FIELDS), `${t} should need no particular field`);
  }
});

test("a form defaults to workspace-only, never public", () => {
  // A space's entries are internal. A form defaulting to public would expose
  // them on a token URL the moment someone created a view.
  const cfg = typeConfigFor("form", RICH_FIELDS);
  assert.equal(cfg?.type === "form" && cfg.requiresAuth, true);
});

test("deleted fields are never chosen", () => {
  const fields = [field("f_title", "Title", "text"), field("f_gone", "Status", "select", true)];
  assert.equal(typeConfigFor("kanban", fields), null);
});

test("creatableViewTypes reports only what the fields support", () => {
  assert.deepEqual(creatableViewTypes(BARE_FIELDS), ["list", "table", "form"]);
  assert.deepEqual(
    [...creatableViewTypes(RICH_FIELDS)].sort(),
    [...SPACE_VIEW_TYPES].sort(),
  );
});

// ─── offeredViewTypes (plan 2 task 4) ───────────────────────────────────────

test("offeredViewTypes intersects config with what the fields support", () => {
  // Both gates matter: config says what the space offers, fields say what is
  // constructible.
  assert.deepEqual(
    offeredViewTypes(RICH_FIELDS, ["list", "calendar"]),
    ["list", "calendar"],
  );
});

test("a config-allowed type with no field to build it is dropped", () => {
  // BARE_FIELDS has no date field, so calendar cannot render however much the
  // config permits it.
  assert.deepEqual(offeredViewTypes(BARE_FIELDS, ["list", "calendar"]), ["list"]);
});

test("a buildable type the config excludes is dropped", () => {
  assert.equal(offeredViewTypes(RICH_FIELDS, ["list"]).includes("calendar"), false);
});

test("never returns empty — falls back to list", () => {
  // A space configured into offering nothing would otherwise render an empty
  // picker, making saved views uncreatable with no way to recover from the UI.
  assert.deepEqual(offeredViewTypes(BARE_FIELDS, ["calendar", "timeline"]), ["list"]);
  assert.deepEqual(offeredViewTypes(BARE_FIELDS, []), ["list"]);
});

test("preserves the canonical order, not the config's order", () => {
  // The picker should read the same everywhere regardless of how a space
  // happened to write its config array.
  assert.deepEqual(
    offeredViewTypes(RICH_FIELDS, ["calendar", "list", "table"]),
    ["list", "table", "calendar"],
  );
});
