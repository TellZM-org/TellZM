// A form on a page: whoever may open the page fills it in; it writes with the rights of the person who last changed it (spec 088).
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { accessWorld, type AccessWorld } from "../../project-access/__tests__/world.js";
import { spaceIn, type SpaceWorld } from "../../space/__tests__/space-world.js";
import { batchMutate, insertBlock, updateBlock } from "../page-block.service.js";
import { deleteSubmission, submitForm } from "../page-form.service.js";

let w: AccessWorld;
let s: SpaceWorld;
let pageId: string;
let reader: string;
let maria: string;

beforeEach(async () => {
  w = await accessWorld();
  s = await spaceIn(w);
  reader = await w.person("Rita", { view: "workspace" });
  maria = await w.person("Maria", { view: "workspace" });
  await s.give(maria, "contributor");
  pageId = (await prisma.page.create({ data: { workspaceId: w.workspaceId, title: "Ask us", ownerId: w.owner } })).id;
});

const props = (targetId: string, over: object = {}) => ({
  fields: [{ key: "what", type: "text", label: "What", required: false }],
  targetType: "base_table",
  targetId,
  fieldMappings: [{ formFieldKey: "what", targetFieldId: s.titleId }],
  ...over,
});
const insert = (userId: string, targetId = s.tableId) => insertBlock(prisma, { pageId, type: "form", props: props(targetId), createdById: userId });
const formOf = async (userId: string) => {
  const made = await insert(userId);
  if ("error" in made) throw new Error(made.message);
  return made.data.id;
};
const submit = (blockId: string, userId = reader) => submitForm(prisma, pageId, blockId, userId, { what: "Hello" });

describe("putting a form on a page", () => {
  it("needs the contributor role in the space of its table, on every way to write a block", async () => {
    const plain = await prisma.baseTable.create({ data: { workspaceId: w.workspaceId, name: "Plain", createdById: w.owner } });
    const refused = { error: "FORBIDDEN", message: expect.stringContaining("contributor role") };
    expect(await insert(reader)).toMatchObject(refused);
    const own = await insert(reader, plain.id);
    if ("error" in own) throw new Error(own.message);
    expect(await updateBlock(prisma, own.data.id, { props: props(s.tableId), updatedById: reader })).toMatchObject(refused);
    expect(
      await batchMutate(prisma, pageId, [{ op: "insert", data: { type: "form", props: props(s.tableId), position: 9 } }], reader),
    ).toMatchObject(refused);
  });

  it("a table that is closed or of another workspace is missing", async () => {
    const other = await accessWorld();
    const foreign = await prisma.baseTable.create({ data: { workspaceId: other.workspaceId, name: "Foreign", createdById: other.owner } });
    expect(await insert(maria, foreign.id)).toEqual({ error: "NOT_FOUND", message: "Table not found" });
  });

  it("the table it has already is not asked again", async () => {
    const id = await formOf(maria);
    expect(await updateBlock(prisma, id, { props: props(s.tableId, { submitLabel: "Send" }), updatedById: reader })).toHaveProperty("data");
  });
});

describe("filling it in", () => {
  it("needs no role of the person who does; the entry is theirs", async () => {
    const id = await formOf(maria);
    expect(await submit(id)).toHaveProperty("data");
    expect(await s.entries()).toMatchObject([{ createdById: reader, title: "Hello" }]);
  });

  it("saves nothing when the person who last changed the form may not write there any more", async () => {
    const id = await formOf(maria);
    await s.take(maria);
    const refused = { error: "FORBIDDEN", message: "This form cannot save answers at the moment. Tell the owner of the page." };
    expect(await submit(id)).toEqual(refused);
    // The owner of the page changes it: now it is theirs.
    await updateBlock(prisma, id, { props: props(s.tableId, { submitLabel: "Send" }), updatedById: w.owner });
    expect(await submit(id)).toHaveProperty("data");
    // Taken over by somebody without a role, it stops again.
    await prisma.pageBlock.update({ where: { id }, data: { updatedById: reader } });
    expect(await submit(id)).toEqual(refused);
    expect((await s.entries()).length).toBe(1);
    expect(await prisma.formSubmission.count({ where: { blockId: id } })).toBe(1);
  });
});

describe("deleting an answer", () => {
  it("asks for the entry it made and puts that into the bin", async () => {
    const id = await formOf(maria);
    const sent = await submit(id);
    if ("error" in sent) throw new Error(sent.message);
    const { submissionId, resultRecordId } = sent.data;
    expect(await deleteSubmission(prisma, pageId, id, submissionId, maria)).toMatchObject({ error: "FORBIDDEN" });
    expect(await prisma.formSubmission.count({ where: { id: submissionId } })).toBe(1);

    expect(await deleteSubmission(prisma, pageId, id, submissionId, w.owner)).toHaveProperty("data");
    expect((await prisma.baseRecord.findUniqueOrThrow({ where: { id: resultRecordId! } })).deletedAt).not.toBeNull();
  });
});

describe("an answer that does not fit its column", () => {
  const column = async (type: string, config: object = {}) =>
    (await prisma.baseField.create({ data: { tableId: s.tableId, name: type, type, config: { type, ...config }, position: 5 } })).id;
  const ask = async (columns: Record<string, string>, answers: Record<string, unknown>) => {
    const fields = Object.keys(columns).map((key) => ({ key, type: "text", label: key, required: false }));
    const fieldMappings = Object.entries(columns).map(([formFieldKey, targetFieldId]) => ({ formFieldKey, targetFieldId }));
    const made = await insertBlock(prisma, { pageId, type: "form", props: props(s.tableId, { fields, fieldMappings }), createdById: maria });
    if ("error" in made) throw new Error(made.message);
    const sent = await submitForm(prisma, pageId, made.data.id, reader, answers);
    if ("error" in sent) throw new Error(sent.message);
    const submission = await prisma.formSubmission.findUniqueOrThrow({ where: { id: sent.data.submissionId } });
    const record = submission.resultRecordId && (await prisma.baseRecord.findUniqueOrThrow({ where: { id: submission.resultRecordId } }));
    return { kept: submission.values, values: record ? record.values : null };
  };

  it("is written the way the column takes it, or left out of the entry, and is kept as it was given", async () => {
    const options = { options: [{ id: "red", label: "Red", color: "#f00" }] };
    const [done, price, colour, tags, site] = [await column("checkbox"), await column("number"), await column("select", options), await column("multi_select", options), await column("url")];
    const answers = { title: "Hello", done: "Yes", price: "12.5", colour: "Blue", tags: "Red", site: "not an address" };
    const { kept, values } = await ask({ title: s.titleId, done, price, colour, tags, site }, answers);
    expect(kept).toEqual(answers);
    expect(values).toEqual({ [s.titleId]: "Hello", [done]: true, [price]: 12.5, [tags]: ["red"] });
  });

  it("is not lost when the space asks for more than the form: the owner of the page is told", async () => {
    const place = await column("text");
    await prisma.space.update({ where: { id: s.spaceId }, data: { config: { requiredFieldIds: [place] } } });
    const { kept, values } = await ask({ title: s.titleId }, { title: "Hello" });
    expect({ kept, values }).toEqual({ kept: { title: "Hello" }, values: null });
    expect(await prisma.notification.findMany({ where: { type: "form_submission" } })).toMatchObject([
      { userId: w.owner, body: expect.stringContaining("The answer is kept, but it is not in the table") },
    ]);
  });
});
