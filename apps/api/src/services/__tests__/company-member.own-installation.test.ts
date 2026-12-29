// On an installation of one company, taking somebody out of it ends their account (spec 081). What they owned alone goes to
// the owner of the company first, as the question before says (spec 088).
import { beforeEach, expect, it, vi } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { removeMember } from "../company-member.service.js";
import { createWorkspace } from "../workspace.service.js";

vi.mock("../installation.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../installation.service.js")>()),
  isOwnInstallation: () => true,
}));

let n = Date.now();
let companyId: string;
let boss: string;
let dora: string;
let solo: string;

const person = async (name: string, isSystemAdmin = false) =>
  (await prisma.user.create({ data: { clerkId: `oi_${(n += 1)}`, email: `oi-${n}@example.test`, name, isSystemAdmin } })).id;

beforeEach(async () => {
  [boss, dora] = [await person("Boss", true), await person("Dora")];
  companyId = (
    await prisma.company.create({
      data: { name: "One", slug: `oi-${(n += 1)}`, effectivePlanKey: "ENTERPRISE", members: { create: [{ userId: boss, role: "OWNER" }, { userId: dora, role: "MEMBER" }] } },
    })
  ).id;
  const made = await createWorkspace(prisma, dora, { name: "Solo", slug: `oi-${(n += 1)}`, companyId } as never);
  if (!("data" in made)) throw new Error(JSON.stringify(made));
  solo = made.data.id;
});

const owners = async () =>
  (await prisma.workspaceMember.findMany({ where: { workspaceId: solo, role: "OWNER", isActive: true }, select: { userId: true } })).map(({ userId }) => userId);
async function removeDora() {
  const asked = await removeMember(prisma, companyId, dora, boss);
  if (!("details" in asked) || !asked.details) throw new Error(JSON.stringify(asked));
  expect(asked.details).toMatchObject({ workspaces: [{ id: solo, becomesYours: true }] });
  expect(await owners()).toEqual([dora]);
  return removeMember(prisma, companyId, dora, boss, null, { confirmWorkspaces: (asked.details as { fingerprint: string }).fingerprint });
}

it.each([["nobody else in it", false], ["a colleague in it", true]])("a workspace with %s goes to the owner of the company", async (_what, colleague) => {
  if (colleague) await prisma.workspaceMember.create({ data: { workspaceId: solo, userId: await person("Cole"), role: "MEMBER" } });
  expect(await removeDora()).toHaveProperty("data");
  expect(await owners()).toEqual([boss]);
  expect((await prisma.user.findUniqueOrThrow({ where: { id: dora } })).deletedAt).not.toBeNull();
});
