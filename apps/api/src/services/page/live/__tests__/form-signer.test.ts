// A form writes with the rights of the person who last changed it. When several people changed the page between two saves,
// nobody gets a form in their name that somebody else pointed at the table of a space (spec 088).
import { afterEach, beforeEach, expect, it } from "vitest";
import type { Redis } from "ioredis";
import * as Y from "yjs";
import { prisma } from "../../../../__tests__/setup.js";
import { accessWorld, type AccessWorld } from "../../../project-access/__tests__/world.js";
import { spaceIn, type SpaceWorld } from "../../../space/__tests__/space-world.js";
import { submitForm } from "../../page-form.service.js";
import { signersOfForms } from "../../page-place.js";
import { __resetLiveRegistryForTests, acquireLiveDoc, applyClientUpdate, projectNow } from "../registry.js";
import { ClientDoc, ManualTime, browserId, makeDeps, seedPage, testRedis } from "./live-test-kit.js";

let redis: Redis;
let w: AccessWorld;
let s: SpaceWorld;
let rita: string;
let maria: string;

beforeEach(async () => {
  redis = testRedis();
  w = await accessWorld();
  s = await spaceIn(w);
  [rita, maria] = [await w.person("Rita", { view: "workspace" }), await w.person("Maria", { view: "workspace" })];
  await s.give(maria, "contributor");
});
afterEach(async () => {
  __resetLiveRegistryForTests();
  await redis.quit();
});

const formProps = () => ({
  fields: [{ key: "what", type: "text", label: "What", required: false }],
  targetType: "base_table",
  targetId: s.tableId,
  fieldMappings: [{ formFieldKey: "what", targetFieldId: s.titleId }],
});
const newPage = async () => {
  const owner = await prisma.user.findUniqueOrThrow({ where: { id: w.owner } });
  return seedPage(["one"], { user: owner, workspace: w.workspace } as Parameters<typeof seedPage>[1]);
};

/** Each person's change, in this order, before one save. */
async function formMadeBy(maker: string, typist: string | null) {
  const { page, blockIds } = await newPage();
  const kit = makeDeps(redis, new ManualTime());
  const acquired = await acquireLiveDoc(kit.deps, page.id);
  if (!("live" in acquired)) throw new Error("expected to own the page");
  const { live } = acquired;
  live.sockets.add("s1");
  const client = new ClientDoc(Y.encodeStateAsUpdate(live.ydoc));
  const id = browserId();
  await applyClientUpdate(kit.deps, live, client.insertBlock(1, { id, type: "form", content: null, props: formProps() }), maker);
  if (typist) await applyClientUpdate(kit.deps, live, client.type(blockIds[0]!, " more"), typist);
  expect(await projectNow(kit.deps, live)).toMatchObject({ status: "ok" });
  return { pageId: page.id, blockId: id };
}
const answer = ({ pageId, blockId }: { pageId: string; blockId: string }) => submitForm(prisma, pageId, blockId, rita, { what: "Hello" });

it("a form stays with nobody's rights when one of the people may not write into its table", async () => {
  expect(await answer(await formMadeBy(rita, maria))).toMatchObject({ error: "FORBIDDEN" });
  expect(await answer(await formMadeBy(rita, null))).toMatchObject({ error: "FORBIDDEN" });
  expect(await s.entries()).toEqual([]);
});

it("works when all of them may", async () => {
  expect(await answer(await formMadeBy(maria, w.owner))).toHaveProperty("data");
});

it("asks for a new table only, not for a form that keeps its own", async () => {
  const form = await formMadeBy(maria, null);
  const page = { id: form.pageId, workspaceId: w.workspaceId };
  const signers = (props: object) => signersOfForms(prisma, page, [maria, rita], [{ id: form.blockId, props }]);
  expect((await signers({ ...formProps(), submitLabel: "Send" })).size).toBe(0);
  const other = await spaceIn(w, "Plans");
  await prisma.spaceRole.create({ data: { spaceId: other.spaceId, subjectType: "user", subjectId: maria, role: "contributor" } });
  expect(await signers({ ...formProps(), targetId: other.tableId })).toEqual(new Map([[form.blockId, rita]]));
});
