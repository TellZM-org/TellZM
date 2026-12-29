// A process writes its record into a space with the role of the person who chose the table (spec 088).
import { beforeEach, expect, it } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { accessWorld, type AccessWorld } from "../../project-access/__tests__/world.js";
import { spaceIn, type SpaceWorld } from "../../space/__tests__/space-world.js";
import { triggerInstance } from "../engine.service.js";
import { updateFromSpec } from "../template.service.js";

let w: AccessWorld;
let s: SpaceWorld;
let rita: string;
let maria: string;
let formId: string;
let templateId: string;

beforeEach(async () => {
  w = await accessWorld();
  s = await spaceIn(w);
  rita = await w.person("Rita", { view: "workspace" });
  maria = await w.person("Maria", { view: "workspace" });
  await s.give(maria, "contributor");
  const answers = await prisma.baseTable.create({ data: { workspaceId: w.workspaceId, name: "Answers", createdById: w.owner } });
  formId = (
    await prisma.form.create({
      data: { workspaceId: w.workspaceId, slug: `f-${s.spaceId}`, name: "Intake", tableId: answers.id, createdById: w.owner, fields: [], fieldMappings: [], status: "PUBLISHED" },
    })
  ).id;
  const nodes = [{ ref: "one", formId, label: "One", ownerResolver: { type: "user", userId: w.owner } }];
  templateId = (
    await prisma.formProcessTemplate.create({
      data: { workspaceId: w.workspaceId, createdById: maria, name: "Check", status: "PUBLISHED", triggerFormId: formId, triggerFormRef: "one", masterTableId: s.tableId, nodes, edges: [] },
    })
  ).id;
});

const start = () => triggerInstance(prisma, templateId, rita, {});
const save = (userId: string, spec: object) => updateFromSpec(prisma, templateId, userId, spec);
const setBy = async () => (await prisma.formProcessTemplate.findUniqueOrThrow({ where: { id: templateId } })).tableSetById;
const stopped = { error: "FORBIDDEN", message: expect.stringContaining("cannot save its record: Stopped: Maria") };

it("goes on when somebody with the role saves it again after its maker lost theirs", async () => {
  expect(await start()).toHaveProperty("data");
  await s.take(maria);
  expect(await start()).toMatchObject(stopped);

  // Rita has no role in the space: she may go on changing the process, and it stays stopped.
  expect(await save(rita, { name: "Check 2", masterTableId: s.tableId })).toHaveProperty("data");
  expect(await setBy()).toBeNull();
  expect(await start()).toMatchObject(stopped);

  expect(await save(w.owner, { masterTableId: s.tableId })).toHaveProperty("data");
  expect(await setBy()).toBe(w.owner);
  expect(await start()).toHaveProperty("data");
});

it("stays with the person who chose the table while they may write there", async () => {
  expect(await save(w.owner, { name: "Check 2", masterTableId: s.tableId })).toHaveProperty("data");
  expect(await setBy()).toBeNull();
  const other = await spaceIn(w, "Plans");
  expect(await save(rita, { masterTableId: other.tableId })).toMatchObject({ error: "FORBIDDEN" });
  expect(await save(w.owner, { masterTableId: other.tableId })).toHaveProperty("data");
  expect(await setBy()).toBe(w.owner);
});
