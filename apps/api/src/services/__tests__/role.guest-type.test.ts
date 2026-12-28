/** Spec 086 R12: the built-in role Guest and the membership type GUEST go together, and the seats follow. */
import { beforeEach, expect, it, vi } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { assignRoleToMember, deleteRole } from "../role.service.js";
import { isAccessLoss } from "../project-access/index.js";
import { accessWorld, type AccessWorld } from "../project-access/__tests__/world.js";

const scheduleSeatSync = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../../edition/entitlements.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../edition/entitlements.js")>()),
  scheduleSeatSync,
}));

let w: AccessWorld;
let guest: string;
let member: string;
beforeEach(async () => {
  scheduleSeatSync.mockClear();
  w = await accessWorld();
  guest = await w.role("own", { name: "Guest", isBuiltIn: true });
  member = await w.role("workspace", { name: "Member", isBuiltIn: true });
});

const row = (userId: string) => prisma.workspaceMember.findFirstOrThrow({ where: { workspaceId: w.workspaceId, userId } });
const give = async (userId: string, roleId: string, confirmed?: string) =>
  assignRoleToMember(prisma, (await row(userId)).id, roleId, w.workspaceId, w.owner, { confirmAccessLoss: confirmed });

it("the role Guest makes a member a guest, every other role makes a guest a member", async () => {
  const mia = await w.person("Mia", { view: "own" });
  expect(await give(mia, guest)).toHaveProperty("data");
  expect(await row(mia)).toMatchObject({ role: "GUEST", roleId: guest });
  expect(scheduleSeatSync).toHaveBeenCalledWith(w.company.id);

  for (const roleId of [member, await w.role("team", { name: "Reader" })]) {
    await give(mia, guest);
    await give(mia, roleId);
    expect(await row(mia)).toMatchObject({ role: "MEMBER", roleId });
  }
  // A role of one's own that is only called so is no built-in role.
  const other = await accessWorld();
  const lookalike = await other.role("own", { name: "Guest" });
  const ina = await other.person("Ina");
  const { id } = await prisma.workspaceMember.findFirstOrThrow({ where: { userId: ina } });
  await assignRoleToMember(prisma, id, lookalike, other.workspaceId, other.owner);
  expect(await prisma.workspaceMember.findFirst({ where: { id } })).toMatchObject({ role: "MEMBER" });
});

it("an owner gets no other role, and an admin becomes a guest only with the role Guest", async () => {
  for (const roleId of [guest, member]) {
    const before = await row(w.owner);
    expect(await give(w.owner, roleId)).toMatchObject({ error: "FORBIDDEN" });
    expect(await row(w.owner)).toEqual(before);
  }
  const ada = await w.person("Ada", { type: "ADMIN" });
  expect(await give(ada, member)).toHaveProperty("data");
  expect(await row(ada)).toMatchObject({ role: "ADMIN", roleId: member });
  expect(await give(ada, guest)).toHaveProperty("data");
  expect(await row(ada)).toMatchObject({ role: "GUEST", roleId: guest });
});

it("a change that closes projects is still asked for first, and nothing changes until then", async () => {
  const mia = await w.person("Mia", { view: "workspace" });
  await w.project();
  const refused = await give(mia, guest);
  if (!isAccessLoss(refused)) throw new Error(JSON.stringify(refused));
  expect(await row(mia)).toMatchObject({ role: "MEMBER" });
  expect(await give(mia, guest, refused.details.fingerprint)).toHaveProperty("data");
  expect(await row(mia)).toMatchObject({ role: "GUEST" });
});

it("when a role is deleted, its members get the role Member and its guests the role Guest", async () => {
  const roleId = await w.role("own", { name: "Visitors" });
  const mia = await w.person("Mia");
  const gina = await w.person("Gina", { type: "GUEST" });
  await prisma.workspaceMember.updateMany({ where: { userId: { in: [mia, gina] } }, data: { roleId } });

  expect(await deleteRole(prisma, roleId, w.workspaceId, w.owner)).toHaveProperty("data");
  expect(await row(mia)).toMatchObject({ role: "MEMBER", roleId: member });
  expect(await row(gina)).toMatchObject({ role: "GUEST", roleId: guest });
});
