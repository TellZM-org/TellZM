/** The world of the tests about closed projects opens to each person what its description says. */
import { expect, it } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { getProjectAccess } from "../../services/project-access/index.js";
import { closedProjectWorld } from "./closed-project-world.js";

it("Olaf and Tarek see all, Lena A and her task, Gina A, Nils nothing", async () => {
  const w = await closedProjectWorld();
  const seen = async (person: { id: string }) => {
    const { workspaceId: _id, ...access } = await getProjectAccess(prisma, person.id, w.workspaceId);
    return access;
  };
  expect(await seen(w.olaf)).toEqual({ all: true });
  expect(await seen(w.tarek)).toEqual({ all: true });
  const hers = [w.assignedId, w.assignedChildId, w.assignedGrandchildId].sort();
  expect(await seen(w.lena)).toEqual({ all: false, projectIds: [w.a.projectId], taskIds: hers });
  expect(await seen(w.gina)).toEqual({ all: false, projectIds: [w.a.projectId], taskIds: [] });
  expect(await seen(w.nils)).toEqual({ all: false, projectIds: [], taskIds: [] });
});
