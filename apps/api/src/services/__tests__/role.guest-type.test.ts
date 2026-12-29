/** The type of a membership follows its role (Guest: spec 086 R12, Admin: spec 088), and the seats follow. */
import { beforeEach, expect, it, vi } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { assignRoleToMember, deleteRole } from "../role.service.js";
import { isAdministrator } from "../administrators.js";
import { isAccessLoss } from "../project-access/index.js";
import { accessWorld, type AccessWorld } from "../project-access/__tests__/world.js";

const scheduleSeatSync = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../../edition/entitlements.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../edition/entitlements.js")>()),
  scheduleSeatSync,
}));

const assertSeats = vi.hoisted(() => vi.fn());
vi.mock("../workspace.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../workspace.service.js")>();
  assertSeats.mockImplementation(real.assertSeats);
  return { ...real, assertSeats };
});

let w: AccessWorld;
let guest: string;
let member: string;
let admin: string;
beforeEach(async () => {
  scheduleSeatSync.mockClear();
  assertSeats.mockClear();
  w = await accessWorld();
  guest = await w.role("own", { name: "Guest", isBuiltIn: true });
  member = await w.role("workspace", { name: "Member", isBuiltIn: true });
  admin = await w.role("workspace", { name: "Admin", isBuiltIn: true });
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

it("an owner gets no other role; an admin is one with the role Admin and no other", async () => {
  for (const roleId of [guest, member]) {
    const before = await row(w.owner);
    expect(await give(w.owner, roleId)).toMatchObject({ error: "FORBIDDEN" });
    expect(await row(w.owner)).toEqual(before);
  }
  const ada = await w.person("Ada", { type: "ADMIN" });
  expect(await give(ada, member)).toHaveProperty("data");
  expect(await row(ada)).toMatchObject({ role: "MEMBER", roleId: member });
  expect(await isAdministrator(prisma, { workspaceId: w.workspaceId, userId: ada })).toBe(false);
  const audit = await prisma.permissionAuditLog.findFirstOrThrow({ where: { roleAction: "role_assigned_to_member" } });
  expect([audit.before, audit.after]).toEqual([{ roleId: null, type: "ADMIN" }, { roleId: member, type: "MEMBER" }]);

  for (const start of [member, guest]) {
    expect(await give(ada, start)).toHaveProperty("data");
    expect(await give(ada, admin)).toHaveProperty("data");
    expect(await row(ada)).toMatchObject({ role: "ADMIN", roleId: admin });
  }
  expect(await isAdministrator(prisma, { workspaceId: w.workspaceId, userId: ada })).toBe(true);
  expect(await give(ada, guest)).toHaveProperty("data");
  expect(await row(ada)).toMatchObject({ role: "GUEST", roleId: guest });
  // A role of one's own that is only called so makes nobody an admin.
  const other = await accessWorld();
  const lookalike = await other.role("own", { name: "Admin" });
  const { id } = await prisma.workspaceMember.findFirstOrThrow({ where: { userId: await other.person("Ina") } });
  await assignRoleToMember(prisma, id, lookalike, other.workspaceId, other.owner);
  expect(await prisma.workspaceMember.findFirst({ where: { id } })).toMatchObject({ role: "MEMBER" });
});

it("a guest who becomes an admin takes a seat, and is asked about it like one who becomes a member", async () => {
  const gina = await w.person("Gina", { type: "GUEST" });
  assertSeats.mockResolvedValueOnce({ ok: false, error: { error: "SEAT_CHARGE_CONFIRMATION_REQUIRED", message: "One more seat" } });
  expect(await give(gina, admin)).toMatchObject({ error: "SEAT_CHARGE_CONFIRMATION_REQUIRED" });
  expect(await row(gina)).toMatchObject({ role: "GUEST" });
  expect(await give(gina, admin)).toHaveProperty("data");
  expect(assertSeats).toHaveBeenCalledTimes(2);
  assertSeats.mockClear();
  expect(await give(gina, member)).toHaveProperty("data");
  expect(assertSeats).not.toHaveBeenCalled();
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
  const ada = await w.person("Ada", { type: "ADMIN" });
  await prisma.workspaceMember.updateMany({ where: { userId: { in: [mia, gina, ada] } }, data: { roleId } });

  expect(await deleteRole(prisma, roleId, w.workspaceId, w.owner)).toHaveProperty("data");
  expect(await row(mia)).toMatchObject({ role: "MEMBER", roleId: member });
  expect(await row(gina)).toMatchObject({ role: "GUEST", roleId: guest });
  // Somebody of the type ADMIN held another role from before spec 088.
  expect(await row(ada)).toMatchObject({ role: "MEMBER", roleId: member });
});
