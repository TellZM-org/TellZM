import { beforeEach, describe, expect, it } from "vitest";
import type { FormFieldDef } from "@axon/shared-types";
import { prisma, resetDb } from "../../__tests__/setup.js";
import { columnShape, fieldFromDb } from "../base/field-types.js";
import { addField, createForm, submitForm, transitionFormStatus, updateForm } from "../form.service.js";

const rnd = () => Math.random().toString(36).slice(2, 10);
const field = (key: string, type = "text", more: object = {}) => ({ key, type, label: key, required: false, ...more }) as FormFieldDef;

let userId: string;
let formId: string;
let tableId: string;

const columns = async () =>
  (await prisma.baseField.findMany({ where: { tableId, deletedAt: null }, orderBy: { position: "asc" } })).map(fieldFromDb);
const names = async () => (await columns()).map((c) => c.name);

beforeEach(async () => {
  await resetDb();
  const user = await prisma.user.create({ data: { clerkId: `c_${rnd()}`, email: `t${rnd()}@local`, name: "Owner" } });
  const company = await prisma.company.create({ data: { name: "Co", slug: `co-${rnd()}` } });
  const workspace = await prisma.workspace.create({ data: { name: "WS", slug: `ws-${rnd()}`, companyId: company.id } });
  userId = user.id;
  await prisma.workspaceMember.create({ data: { workspaceId: workspace.id, userId, role: "OWNER" } });
  const form = await createForm(prisma, workspace.id, userId, { name: "Order", fields: [field("title")] });
  if (!("data" in form) || !form.data) throw new Error("no form");
  ({ formId, tableId } = form.data);
  await transitionFormStatus(prisma, formId, "published");
});

describe("the columns of a form's table", () => {
  it("a field added after publishing gets its column, and answers fill it", async () => {
    await updateForm(prisma, formId, {
      fields: [
        field("title"),
        field("taste", "select", { options: ["Herb", "Mint"] }),
        field("extras", "multi_select", { options: ["Ice", "Lemon"] }),
        field("gift", "checkbox"),
        field("paper", "attachment"),
      ],
    });
    expect((await columns()).map((c) => [c.name, c.type, c.config.type])).toEqual([
      ["title", "text", "text"],
      ["taste", "select", "select"],
      ["extras", "multi_select", "multi_select"],
      ["gift", "checkbox", "checkbox"],
      ["paper", "attachment", "attachment"],
    ]);

    const file = { fileId: "f1", fileName: "list.pdf", mimeType: "application/pdf", size: 12, storageUrl: "https://files.example/1" };
    const sent = await submitForm(prisma, formId, userId, { title: "One", taste: "Herb", extras: ["Ice"], gift: true, paper: [file] });
    if (!("data" in sent) || !sent.data) throw new Error("not sent");
    const record = await prisma.baseRecord.findUniqueOrThrow({ where: { id: sent.data.recordId } });
    const values = record.values as Record<string, unknown>;
    expect((await columns()).map((c) => values[c.id])).toEqual([
      "One",
      "Herb",
      ["Ice"],
      true,
      [{ attachmentId: "f1", url: "https://files.example/1", filename: "list.pdf", sizeBytes: 12, mimeType: "application/pdf" }],
    ]);
  });

  it("a renamed field renames its column; a field taken out keeps it", async () => {
    await updateForm(prisma, formId, { fields: [field("title", "text", { label: "Name" }), field("more")] });
    await updateForm(prisma, formId, { fields: [field("title", "text", { label: "Name" })] });
    expect(await names()).toEqual(["Name", "more"]);
  });

  it("a column of another table is not taken, renamed or filled", async () => {
    const { workspaceId } = await prisma.baseTable.findUniqueOrThrow({ where: { id: tableId } });
    const other = await prisma.baseTable.create({ data: { workspaceId, name: "Other", createdById: userId } });
    const foreign = await prisma.baseField.create({ data: { tableId: other.id, name: "Salary", type: "text", config: { type: "text" }, position: 0 } });
    const fieldMappings = [{ formFieldKey: "title", targetFieldId: foreign.id }];
    await updateForm(prisma, formId, { fields: [field("title", "text", { label: "Changed" })], fieldMappings });
    expect((await prisma.baseField.findUniqueOrThrow({ where: { id: foreign.id } })).name).toBe("Salary");
    const own = new Set((await columns()).map((column) => column.id));
    const mapped = (await prisma.form.findUniqueOrThrow({ where: { id: formId } })).fieldMappings as { targetFieldId: string }[];
    expect(mapped.map(({ targetFieldId }) => own.has(targetFieldId))).toEqual([true]);
  });

  it("a column renamed in the table keeps that name while its field is not renamed", async () => {
    await prisma.baseField.updateMany({ where: { tableId, name: "title" }, data: { name: "Customer" } });
    await updateForm(prisma, formId, { fields: [field("title", "text", { placeholder: "Your name" }), field("more")] });
    expect(await names()).toEqual(["Customer", "more"]);
  });

  it("two saves at the same moment add a column once", async () => {
    const fields = [field("title"), field("more")];
    await Promise.all([updateForm(prisma, formId, { fields }), updateForm(prisma, formId, { fields })]);
    expect(await names()).toEqual(["title", "more"]);
  });

  it("publishing adds the columns a form of an earlier version lacks", async () => {
    await transitionFormStatus(prisma, formId, "draft");
    await prisma.form.update({ where: { id: formId }, data: { fields: [field("title"), field("later")] as never } });
    await transitionFormStatus(prisma, formId, "published");
    expect(await names()).toEqual(["title", "later"]);
  });

  it("a single field added by an assistant has a proper column too", async () => {
    await addField(prisma, formId, field("taste", "select", { options: ["Herb"] }));
    expect((await columns())[1]?.config).toMatchObject({ type: "select", options: [{ id: "Herb", label: "Herb" }] });
  });
});

describe("columns stored by earlier versions are read as they were meant", () => {
  it.each([
    ["select", { options: ["Herb"] }, { type: "select", config: { type: "select", options: [{ id: "Herb", label: "Herb" }] } }],
    ["select", { options: ["Ice"], multiple: true }, { type: "multi_select", config: { type: "multi_select", options: [{ id: "Ice" }] } }],
    ["boolean", {}, { type: "checkbox", config: { type: "checkbox" } }],
    ["text", null, { type: "text", config: { type: "text" } }],
  ])("%s %j", (type, config, expected) => {
    expect(columnShape(type, config)).toMatchObject(expected);
  });

  it("a column of a table stays exactly as it is", () => {
    const config = { type: "select", options: [{ id: "o1", label: "Open", color: "#111111" }], cachedLabels: { o0: "Old" } };
    expect(columnShape("select", config)).toEqual({ type: "select", config });
  });
});
