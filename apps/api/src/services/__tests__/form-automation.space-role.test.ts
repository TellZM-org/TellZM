// "Create space entry" of a form writes with the role of the person who saved it (spec 088).
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { accessWorld, type AccessWorld } from "../project-access/__tests__/world.js";
import { spaceIn, type SpaceWorld } from "../space/__tests__/space-world.js";
import { createAutomation, executeFormAutomations, listAutomations, updateAutomation } from "../form-automation.service.js";
import { cloneForm } from "../form.service.js";

let w: AccessWorld;
let s: SpaceWorld;
let formId: string;
let reader: string;
let maria: string;

beforeEach(async () => {
  w = await accessWorld();
  s = await spaceIn(w);
  await prisma.baseTable.update({ where: { id: s.tableId }, data: { primaryFieldId: s.titleId } });
  reader = await w.person("Rita", { view: "workspace" });
  maria = await w.person("Maria", { view: "workspace" });
  await s.give(maria, "contributor");
  const answers = await prisma.baseTable.create({ data: { workspaceId: w.workspaceId, name: "Answers", createdById: w.owner } });
  formId = (
    await prisma.form.create({
      data: { workspaceId: w.workspaceId, slug: `f-${s.spaceId}`, name: "Intake", tableId: answers.id, createdById: w.owner, fields: [], fieldMappings: [] },
    })
  ).id;
});

const entryAction = (spaceId = s.spaceId, title = "From the form") => ({ type: "create_space_entry", config: { spaceId, title } });
const make = (userId: string, actions: unknown[] = [entryAction()]) =>
  createAutomation(prisma, formId, userId, { name: "A", triggerType: "submission_created", actions });
const saved = async (userId: string, actions?: unknown[]) => {
  const made = await make(userId, actions);
  if ("error" in made) throw new Error(made.message);
  return made.data.id;
};
const run = (values: Record<string, unknown> = {}) =>
  executeFormAutomations(prisma, formId, "submission_created", { values, userId: reader, workspaceId: w.workspaceId });
const told = async () =>
  (await prisma.notification.findMany({ where: { type: "form.action_stopped" }, select: { userId: true } })).map((row) => row.userId).sort();

describe("saving", () => {
  it("needs the contributor role in the space that the action names", async () => {
    expect(await make(reader)).toMatchObject({ error: "FORBIDDEN", message: expect.stringContaining("contributor role") });
    expect(await prisma.formAutomation.count({ where: { formId } })).toBe(0);
    expect(await make(maria)).toHaveProperty("data");
  });

  it("a space of another workspace is missing", async () => {
    const other = await accessWorld();
    const foreign = await spaceIn(other);
    expect(await make(maria, [entryAction(foreign.spaceId)])).toEqual({ error: "NOT_FOUND", message: "Space not found" });
  });

  it("an action that stays as it is is not asked, and sending it unchanged does not take it over", async () => {
    const id = await saved(maria);
    expect(await updateAutomation(prisma, id, reader, { name: "B", actions: [entryAction()] })).toHaveProperty("data");
    expect((await prisma.formAutomation.findUniqueOrThrow({ where: { id } })).createdById).toBe(maria);
    expect(await updateAutomation(prisma, id, reader, { actions: [entryAction(s.spaceId, "Other")] })).toMatchObject({ error: "FORBIDDEN" });
  });
});

describe("running", () => {
  it("stops when the maker loses the role, tells them and the owner of the form once, and says why in the list", async () => {
    const id = await saved(maria);
    await run();
    expect((await s.entries()).length).toBe(1);
    expect(await told()).toEqual([]);

    await s.take(maria);
    const { results } = await run();
    // Whoever fills in the form does not learn about people and spaces.
    expect(JSON.stringify(results)).not.toMatch(/Maria|Ideas/);
    await run();
    expect((await s.entries()).length).toBe(1);
    expect(await told()).toEqual([maria, w.owner].sort());

    const listed = await listAutomations(prisma, formId, w.owner);
    expect("data" in listed && listed.data[0]?.stopped).toEqual([
      { message: "Stopped: Maria no longer has the contributor role in the space Ideas.", makerName: "Maria" },
    ]);

    // An admin sends the actions again: that is taking over.
    await updateAutomation(prisma, id, w.owner, { actions: [entryAction()] });
    await run();
    expect((await s.entries()).length).toBe(2);
  });

  it("a space that an answer names is asked for the same person", async () => {
    await saved(reader, [{ type: "create_space_entry", config: { spaceId: "{{where}}", title: "T" } }]);
    await run({ where: s.spaceId });
    expect(await s.entries()).toEqual([]);
  });
});

describe("copying the form", () => {
  it("leaves out the actions that whoever copies it may not set up", async () => {
    await saved(maria);
    const actionsOfCopy = async (userId: string) => {
      const copy = await cloneForm(prisma, formId, userId);
      if (!("data" in copy) || !copy.data) throw new Error("not copied");
      return (await prisma.formAutomation.findMany({ where: { formId: copy.data.formId } })).map((row) => row.createdById);
    };
    expect(await actionsOfCopy(reader)).toEqual([]);
    expect(await actionsOfCopy(w.owner)).toEqual([w.owner]);
  });
});
