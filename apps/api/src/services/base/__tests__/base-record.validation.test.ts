import { describe, it, expect, beforeEach } from "vitest";
import type { BaseField } from "@axon/shared-types";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import {
  validateValuesAgainstFieldsForTest as validate,
  createRecord,
  patchRecord,
} from "../base-record.service.js";

// No sibling BaseField test factory exists yet (checked __tests__/setup.ts and
// the other suites under src/services/base/__tests__), so build minimal but
// fully-typed fields here rather than widening BaseField or reaching for `any`.
function textField(id: string, name: string): BaseField {
  return {
    id,
    tableId: "tbl_1",
    name,
    type: "text",
    config: { type: "text" },
    position: 0,
    isPrimary: false,
    deletedAt: null,
  };
}

function numberField(id: string, name: string): BaseField {
  return {
    id,
    tableId: "tbl_1",
    name,
    type: "number",
    config: { type: "number" },
    position: 1,
    isPrimary: false,
    deletedAt: null,
  };
}

const fields: BaseField[] = [textField("f_title", "Title"), numberField("f_count", "Count")];

describe("validateValuesAgainstFields aggregation", () => {
  it("reports every unknown field, not just the first", () => {
    const r = validate({ bad_one: "x", bad_two: "y" }, fields);
    expect("error" in r).toBe(true);
    if (!("error" in r)) return;
    expect(r.message).toContain("bad_one");
    expect(r.message).toContain("bad_two");
  });

  it("keeps the FIRST violation's code so route status mapping is unchanged", () => {
    const r = validate({ bad_one: "x", f_count: "not-a-number" }, fields);
    expect("error" in r && r.error).toBe("UNKNOWN_FIELD");
  });

  it("reports an unknown field and a type mismatch together", () => {
    const r = validate({ bad_one: "x", f_count: "not-a-number" }, fields);
    if (!("error" in r)) throw new Error("expected failure");
    expect(r.message).toContain("bad_one");
    expect(r.message).toContain("Count");
  });

  it("still passes a wholly valid map", () => {
    expect("error" in validate({ f_title: "hello", f_count: 3 }, fields)).toBe(false);
  });

  it("still ignores __-prefixed keys", () => {
    expect("error" in validate({ __contentTypeId: "ct_1", f_title: "x" }, fields)).toBe(false);
  });
});

// ─── content type validation (DB-backed) ────────────────────────────────────
//
// These need real rows: content-type rules are resolved from the Space that
// owns the record's table, so there is nothing to stub — the whole point of
// the feature is that a table with no Space skips the rules.

const EMPTY_CONFIG = {} as Prisma.InputJsonValue;

type Fixture = {
  tableId: string;
  titleId: string;
  severityId: string;
  ownerId: string;
  /** Space-wide selects the "Task" content type does not declare. */
  categoryId: string;
  statusId: string;
  taskTypeId: string;
  otherSpaceTypeId: string;
  plainTableId: string;
  plainFieldId: string;
  userId: string;
};

async function seedSpaceFixture(): Promise<Fixture> {
  const user = await prisma.user.create({
    data: {
      id: "ct-user",
      clerkId: "clerk_ct",
      email: "ct@local",
      name: "CT User",
      updatedAt: new Date(),
    },
  });
  const company = await prisma.company.create({
    data: { name: "CT Co", slug: `co-${Math.random().toString(36).slice(2, 10)}` },
  });
  const workspace = await prisma.workspace.create({
    data: {
      id: "ct-ws",
      name: "CT Workspace",
      slug: "ct-ws",
      companyId: company.id,
      updatedAt: new Date(),
    },
  });

  async function makeTable(id: string, name: string) {
    return prisma.baseTable.create({
      data: { id, workspaceId: workspace.id, name, createdById: user.id, updatedAt: new Date() },
    });
  }
  async function makeField(tableId: string, name: string, position: number, isPrimary = false) {
    return prisma.baseField.create({
      data: { tableId, name, type: "text", config: EMPTY_CONFIG, position, isPrimary },
    });
  }

  // The space table: Title + Severity + Owner.
  const table = await makeTable("ct-table", "Customer Engagement");
  const title = await makeField(table.id, "Title", 0, true);
  const severity = await makeField(table.id, "Severity", 1);
  const owner = await makeField(table.id, "Owner", 2);

  // Space-wide fields, matching the shape of the reported bug: a select named
  // Category and a select named Status that the "Task" content type below
  // never declares. Severity above is deliberately a TEXT field, so it stays
  // restricted — only a select/multi_select counts as a status/priority chip.
  const category = await prisma.baseField.create({
    data: {
      tableId: table.id,
      name: "Category",
      type: "select",
      config: { type: "select", options: [{ id: "product", label: "Product" }] },
      position: 3,
      isPrimary: false,
    },
  });
  const status = await prisma.baseField.create({
    data: {
      tableId: table.id,
      name: "Status",
      type: "select",
      config: { type: "select", options: [{ id: "new", label: "New" }] },
      position: 4,
      isPrimary: false,
    },
  });

  const space = await prisma.space.create({
    data: {
      workspaceId: workspace.id,
      tableId: table.id,
      name: "Customer Engagement",
      slug: "customer-engagement",
      createdById: user.id,
      updatedAt: new Date(),
    },
  });
  // "Task" declares Title only — Severity and Owner are real table fields the
  // content type does not list. That is the production shape being guarded.
  const taskType = await prisma.spaceContentType.create({
    data: { spaceId: space.id, name: "Task", fieldIds: [title.id] as Prisma.InputJsonValue },
  });

  // A second space with its own content type — used to prove the lookup is
  // scoped by spaceId, not by content-type id alone.
  const otherTable = await makeTable("ct-other-table", "Other Space Table");
  const otherSpace = await prisma.space.create({
    data: {
      workspaceId: workspace.id,
      tableId: otherTable.id,
      name: "Other Space",
      slug: "other-space",
      createdById: user.id,
      updatedAt: new Date(),
    },
  });
  const otherType = await prisma.spaceContentType.create({
    data: { spaceId: otherSpace.id, name: "Note", fieldIds: [] as Prisma.InputJsonValue },
  });

  // A generic data table belonging to no space at all.
  const plainTable = await makeTable("ct-plain-table", "Plain Table");
  const plainField = await makeField(plainTable.id, "Anything", 0, true);

  return {
    tableId: table.id,
    titleId: title.id,
    severityId: severity.id,
    categoryId: category.id,
    statusId: status.id,
    ownerId: owner.id,
    taskTypeId: taskType.id,
    otherSpaceTypeId: otherType.id,
    plainTableId: plainTable.id,
    plainFieldId: plainField.id,
    userId: user.id,
  };
}

describe("content type validation", () => {
  let fx: Fixture;

  beforeEach(async () => {
    fx = await seedSpaceFixture();
  });

  it("rejects a real table field that the declared content type does not list", async () => {
    const r = await createRecord(prisma, {
      tableId: fx.tableId,
      createdById: fx.userId,
      values: { __contentTypeId: fx.taskTypeId, [fx.titleId]: "x", [fx.severityId]: "high" },
    });
    expect("error" in r && r.error).toBe("FIELD_NOT_IN_CONTENT_TYPE");
    if (!("error" in r)) return;
    expect(r.message).toContain("Severity"); // human name, not just the id
    expect(r.message).toContain("Task"); // the content type name
  });

  it("ACCEPTS the same fields when no content type is declared", async () => {
    const r = await createRecord(prisma, {
      tableId: fx.tableId,
      createdById: fx.userId,
      values: { [fx.titleId]: "x", [fx.severityId]: "high" },
    });
    expect("error" in r).toBe(false);
  });

  it("rejects a content type belonging to a different space", async () => {
    const r = await createRecord(prisma, {
      tableId: fx.tableId,
      createdById: fx.userId,
      values: { __contentTypeId: fx.otherSpaceTypeId, [fx.titleId]: "x" },
    });
    expect("error" in r && r.error).toBe("CONTENT_TYPE_NOT_IN_SPACE");
  });

  it("reports every undeclared field at once", async () => {
    const r = await createRecord(prisma, {
      tableId: fx.tableId,
      createdById: fx.userId,
      values: { __contentTypeId: fx.taskTypeId, [fx.severityId]: "high", [fx.ownerId]: "u1" },
    });
    if (!("error" in r)) throw new Error("expected failure");
    expect(r.message).toContain("Severity");
    expect(r.message).toContain("Owner");
  });

  it("still reports UNKNOWN_FIELD for a key that is not a table field at all", async () => {
    const r = await createRecord(prisma, {
      tableId: fx.tableId,
      createdById: fx.userId,
      values: { __contentTypeId: fx.taskTypeId, not_a_field: "x" },
    });
    expect("error" in r && r.error).toBe("UNKNOWN_FIELD");
  });

  it("an update touching only declared fields succeeds on a record holding a stray field", async () => {
    // This is the production case: a Task entry carrying Severity, which the
    // Task type does not declare. Editing its title must keep working.
    const created = await prisma.baseRecord.create({
      data: {
        tableId: fx.tableId,
        createdById: fx.userId,
        values: {
          __contentTypeId: fx.taskTypeId,
          [fx.titleId]: "old",
          [fx.severityId]: "high",
        } as Prisma.InputJsonValue,
      },
    });
    const r = await patchRecord(prisma, created.id, { [fx.titleId]: "new" });
    expect("error" in r).toBe(false);
  });

  it("an update that resends the undeclared field is refused", async () => {
    const created = await prisma.baseRecord.create({
      data: {
        tableId: fx.tableId,
        createdById: fx.userId,
        values: {
          __contentTypeId: fx.taskTypeId,
          [fx.titleId]: "old",
        } as Prisma.InputJsonValue,
      },
    });
    // The content type comes from the STORED record — the patch carries none.
    const r = await patchRecord(prisma, created.id, { [fx.severityId]: "high" });
    expect("error" in r && r.error).toBe("FIELD_NOT_IN_CONTENT_TYPE");
  });

  // ─── The reported bug ──────────────────────────────────────────────────
  // "Creating improvement with category is not working": the entry form
  // renders Category on every content type because Category is a space-level
  // concept, then the API refused the value because the content type did not
  // list it. Accepting it is the fix.

  it("ACCEPTS a space-wide Category the content type does not declare", async () => {
    const r = await createRecord(prisma, {
      tableId: fx.tableId,
      createdById: fx.userId,
      values: { __contentTypeId: fx.taskTypeId, [fx.titleId]: "x", [fx.categoryId]: "product" },
    });
    expect("error" in r).toBe(false);
  });

  it("ACCEPTS a space-wide Status the content type does not declare", async () => {
    const r = await createRecord(prisma, {
      tableId: fx.tableId,
      createdById: fx.userId,
      values: { __contentTypeId: fx.taskTypeId, [fx.titleId]: "x", [fx.statusId]: "new" },
    });
    expect("error" in r).toBe(false);
  });

  it("an update setting only Category on a typed entry succeeds", async () => {
    const created = await prisma.baseRecord.create({
      data: {
        tableId: fx.tableId,
        createdById: fx.userId,
        values: { __contentTypeId: fx.taskTypeId, [fx.titleId]: "old" } as Prisma.InputJsonValue,
      },
    });
    const r = await patchRecord(prisma, created.id, { [fx.categoryId]: "product" });
    expect("error" in r).toBe(false);
  });

  it("still type-checks a space-wide field rather than waving it through", async () => {
    // Being permitted is not being unvalidated: an option id the select does
    // not define is still a TYPE_MISMATCH.
    const r = await createRecord(prisma, {
      tableId: fx.tableId,
      createdById: fx.userId,
      values: { __contentTypeId: fx.taskTypeId, [fx.titleId]: "x", [fx.categoryId]: "not_an_option" },
    });
    expect("error" in r && r.error).toBe("TYPE_MISMATCH");
  });

  it("generic data tables are unaffected — no space, no content-type rules", async () => {
    const r = await createRecord(prisma, {
      tableId: fx.plainTableId,
      createdById: fx.userId,
      values: { [fx.plainFieldId]: "anything" },
    });
    expect("error" in r).toBe(false);
  });
});

// ─── per-space required fields (plan 2 task 3) ──────────────────────────────

describe("required fields", () => {
  let fx: Fixture;

  beforeEach(async () => {
    fx = await seedSpaceFixture();
  });

  async function requireFields(...ids: string[]) {
    await prisma.space.update({
      where: { tableId: fx.tableId },
      data: { config: { requiredFieldIds: ids } as Prisma.InputJsonValue },
    });
  }

  it("rejects a create that omits a required field", async () => {
    await requireFields(fx.statusId);
    const r = await createRecord(prisma, {
      tableId: fx.tableId,
      createdById: fx.userId,
      values: { __contentTypeId: fx.taskTypeId, [fx.titleId]: "x" },
    });
    expect("error" in r && r.error).toBe("REQUIRED_FIELD_MISSING");
    if ("error" in r) expect(r.message).toContain("Status"); // human name, not the id
  });

  it("accepts the same create once the required field is supplied", async () => {
    await requireFields(fx.statusId);
    const r = await createRecord(prisma, {
      tableId: fx.tableId,
      createdById: fx.userId,
      values: { __contentTypeId: fx.taskTypeId, [fx.titleId]: "x", [fx.statusId]: "new" },
    });
    expect("error" in r).toBe(false);
  });

  it("treats null and empty string as missing, not as supplied", async () => {
    await requireFields(fx.titleId);
    for (const bad of [null, ""]) {
      const r = await createRecord(prisma, {
        tableId: fx.tableId,
        createdById: fx.userId,
        values: { __contentTypeId: fx.taskTypeId, [fx.titleId]: bad },
      });
      expect("error" in r && r.error).toBe("REQUIRED_FIELD_MISSING");
    }
  });

  it("applies to an entry that declares no content type at all", async () => {
    // Required fields are a space rule, not a content-type rule.
    await requireFields(fx.statusId);
    const r = await createRecord(prisma, {
      tableId: fx.tableId,
      createdById: fx.userId,
      values: { [fx.titleId]: "x" },
    });
    expect("error" in r && r.error).toBe("REQUIRED_FIELD_MISSING");
  });

  it("a PARTIAL update is not held to fields it does not touch", async () => {
    // Otherwise every existing entry becomes uneditable the moment a field is
    // marked required — including uneditable for filling that very field in.
    await requireFields(fx.statusId);
    const created = await prisma.baseRecord.create({
      data: {
        tableId: fx.tableId,
        createdById: fx.userId,
        values: { __contentTypeId: fx.taskTypeId, [fx.titleId]: "old" } as Prisma.InputJsonValue,
      },
    });
    const r = await patchRecord(prisma, created.id, { [fx.titleId]: "new" });
    expect("error" in r).toBe(false);
  });

  it("a partial update that blanks a required field IS rejected", async () => {
    await requireFields(fx.titleId);
    const created = await prisma.baseRecord.create({
      data: {
        tableId: fx.tableId,
        createdById: fx.userId,
        values: { __contentTypeId: fx.taskTypeId, [fx.titleId]: "old" } as Prisma.InputJsonValue,
      },
    });
    const r = await patchRecord(prisma, created.id, { [fx.titleId]: "" });
    expect("error" in r && r.error).toBe("REQUIRED_FIELD_MISSING");
  });

  it("a space with no config enforces nothing", async () => {
    const r = await createRecord(prisma, {
      tableId: fx.tableId,
      createdById: fx.userId,
      values: { __contentTypeId: fx.taskTypeId, [fx.titleId]: "x" },
    });
    expect("error" in r).toBe(false);
  });

  it("a generic data table is unaffected — required fields are a space concept", async () => {
    await requireFields(fx.titleId);
    const r = await createRecord(prisma, {
      tableId: fx.plainTableId,
      createdById: fx.userId,
      values: { [fx.plainFieldId]: "anything" },
    });
    expect("error" in r).toBe(false);
  });
});
