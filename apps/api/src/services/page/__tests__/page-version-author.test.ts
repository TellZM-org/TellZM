import { beforeEach, expect, it, vi } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces } from "../../../routes/__tests__/authz-harness.js";
import { recordSnapshot } from "../../entity-snapshot/entity-snapshot.service.js";
import { movePage, updatePage } from "../page.service.js";

vi.mock("../../entity-snapshot/entity-snapshot.service.js", () => ({ recordSnapshot: vi.fn(async () => null) }));

beforeEach(() => vi.mocked(recordSnapshot).mockClear());

it("a version made by renaming or moving a page carries the person who did it", async () => {
  const { workspace, owner } = (await seedTwoWorkspaces()).a;
  const page = await prisma.page.create({ data: { workspaceId: workspace.id, title: "Draft", ownerId: owner.id } });

  await updatePage(prisma, page.id, { title: "Plan" }, { actorId: owner.id });
  await movePage(prisma, page.id, { parentPageId: null }, owner.id);

  expect(vi.mocked(recordSnapshot).mock.calls.map(([, input]) => input.authorId)).toEqual([owner.id, owner.id]);
});
