// The template action "create records" asks the space of the table (spec 088).
import { beforeEach, expect, it } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { accessWorld, type AccessWorld } from "../../project-access/__tests__/world.js";
import { spaceIn, type SpaceWorld } from "../../space/__tests__/space-world.js";
import { executeTemplateActions } from "../page-template-action.service.js";
import { publishVersion } from "../page-template-version.service.js";

let w: AccessWorld;
let s: SpaceWorld;
let reader: string;
let maria: string;

beforeEach(async () => {
  w = await accessWorld();
  s = await spaceIn(w);
  reader = await w.person("Rita", { view: "workspace" });
  maria = await w.person("Maria", { view: "workspace" });
  await s.give(maria, "contributor");
});

const actions = () => [{ type: "create_records", order: 0, config: { tableId: s.tableId, records: [{ values: { [s.titleId]: "First" } }] } }];
const run = (userId: string) => executeTemplateActions(prisma, actions(), {}, userId, w.workspaceId);

it("whoever uses the template needs the contributor role", async () => {
  expect(await run(reader)).toEqual([{ type: "create_records", status: "error", code: "FORBIDDEN", error: "You need the contributor role in this space to do this" }]);
  expect(await s.entries()).toEqual([]);
  expect((await run(maria))[0]?.status).toBe("ok");
  expect(await s.entries()).toMatchObject([{ createdById: maria, title: "First" }]);
});

it("a schedule, which runs as its maker, stops with their membership", async () => {
  await prisma.workspaceMember.deleteMany({ where: { userId: maria } });
  expect((await run(maria))[0]?.status).toBe("error");
  expect(await s.entries()).toEqual([]);
});

it("a guest does not reach a table that is not open to them", async () => {
  const gina = await w.person("Gina", { type: "GUEST" });
  const plain = await prisma.baseTable.create({ data: { workspaceId: w.workspaceId, name: "Plain", createdById: w.owner } });
  const [result] = await executeTemplateActions(prisma, [{ ...actions()[0]!, config: { tableId: plain.id, records: [{ values: {} }] } }], {}, gina, w.workspaceId);
  expect(result?.status).toBe("error");
  expect(await prisma.baseRecord.count({ where: { tableId: plain.id } })).toBe(0);
});

it("saving a template asks the same, for what is new in it", async () => {
  const template = await prisma.pageTemplate.create({ data: { workspaceId: w.workspaceId, name: "Weekly", authorId: w.owner, currentVersion: 0 } });
  // Only its author and the admins save a template, so it changes hands here.
  const publish = async (authorId: string) => {
    await prisma.pageTemplate.update({ where: { id: template.id }, data: { authorId } });
    return publishVersion(prisma, template.id, authorId, { blocks: [], variables: [], actions: actions(), conditions: [] });
  };
  expect(await publish(reader)).toMatchObject({ error: "FORBIDDEN" });
  expect(await publish(maria)).toHaveProperty("data");
  expect(await publish(reader)).toHaveProperty("data");
});
