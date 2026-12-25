/** Spec 086 FR-017: `hasOpenProjects` says whether a person can open any project, for the texts on empty screens. */
import { expect, it } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { closedProjectWorld } from "../../routes/__tests__/closed-project-world.js";
import { getMyCapabilities } from "../role.service.js";

it("follows the rule for each person, not the number of projects", async () => {
  const w = await closedProjectWorld();
  const has = async (userId: string) => (await getMyCapabilities(prisma, userId, w.workspaceId)).data.hasOpenProjects;

  expect(await has(w.olaf.id)).toBe(true);
  expect(await has(w.lena.id)).toBe(true);
  expect(await has(w.nils.id)).toBe(false);
  expect(await has("nobody")).toBe(false);

  // A task in a closed project is no open project.
  await prisma.projectMember.deleteMany({ where: { userId: w.lena.id } });
  expect(await has(w.lena.id)).toBe(false);

  // Nobody can open a deleted project, whatever their role shows.
  await prisma.project.updateMany({ where: { workspaceId: w.workspaceId }, data: { deletedAt: new Date() } });
  expect(await has(w.olaf.id)).toBe(false);
});
