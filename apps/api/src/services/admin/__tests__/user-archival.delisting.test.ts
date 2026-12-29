import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { archiveUser } from "../user-archival.service.js";
import { getWorkspace, updateWorkspace, listMembers } from "../../workspace.service.js";
import { resolveOptions } from "../../option-source.service.js";
import { instantiateTemplate } from "../../template-instantiation.service.js";
import { getGroupedView } from "../../bucket.service.js";
import { isServiceError } from "../../../lib/service-result.js";
import type { ArchivalAuditActor } from "@axon/shared-types";

const ACTOR: ArchivalAuditActor = { id: "test-actor", email: "actor@example.com", name: "Actor" };

let sara: string, ali: string, wsA: string;

beforeEach(async () => {
  await prisma.task.deleteMany({});
  await prisma.optionSource.deleteMany({});
  await prisma.template.deleteMany({});
  await prisma.project.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});
  sara = (await prisma.user.create({
    data: { clerkId: "user_ds", email: "ds@example.com", name: "Sara" },
  })).id;
  ali = (await prisma.user.create({
    data: { clerkId: "user_da", email: "da@example.com", name: "Ali" },
  })).id;
  wsA = (await prisma.workspace.create({
    data: { name: "Alpha", slug: "alpha-d", company: { create: { name: "Co", slug: "co-delist" } } },
  })).id;
  await prisma.workspaceMember.create({ data: { workspaceId: wsA, userId: sara, isActive: true } });
  await prisma.workspaceMember.create({ data: { workspaceId: wsA, userId: ali, isActive: true } });
});

describe("delisting", () => {
  it("an archived user is no longer an active member of the workspace", async () => {
    await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);
    const active = await prisma.workspaceMember.findMany({
      where: { workspaceId: wsA, isActive: true },
      select: { userId: true },
    });
    expect(active.map((m) => m.userId)).toEqual([ali]);
  });

  it("keeps the membership row so history survives", async () => {
    await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);
    const all = await prisma.workspaceMember.findMany({ where: { workspaceId: wsA } });
    expect(all).toHaveLength(2);
  });
});

describe("workspace.service member queries", () => {
  it("listMembers omits an archived user entirely", async () => {
    await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);
    const result = await listMembers(prisma, wsA, ali);
    if (isServiceError(result)) throw new Error(`unexpected error: ${result.error}`);
    expect(result.data.map((m) => m.userId)).toEqual([ali]);
  });

  it("still shows a workspace-deactivated (but not globally archived) member, tagged 'deactivated'", async () => {
    // Simulates the existing /workspaces/:id/members/:memberId/deactivate
    // route — a per-workspace deactivation independent of user archival.
    // The member list must keep showing this row (with the right status)
    // so an admin can reactivate them; only a *globally archived* user
    // (User.deletedAt set) must vanish from the list.
    await prisma.workspaceMember.updateMany({
      where: { workspaceId: wsA, userId: sara },
      data: { isActive: false, deactivatedAt: new Date() },
    });
    const result = await listMembers(prisma, wsA, ali);
    if (isServiceError(result)) throw new Error(`unexpected error: ${result.error}`);
    expect(result.data.map((m) => m.userId).sort()).toEqual([ali, sara].sort());
    const saraRow = result.data.find((m) => m.userId === sara);
    expect(saraRow?.status).toBe("deactivated");
  });

  it("getWorkspace refuses an archived member", async () => {
    await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);
    const ws = await getWorkspace(prisma, wsA, sara);
    expect(ws).toBeNull();
  });

  it("updateWorkspace refuses an archived member", async () => {
    await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);
    const result = await updateWorkspace(prisma, wsA, sara, { name: "Renamed" });
    expect(isServiceError(result) && result.error).toBe("NOT_FOUND");
  });
});

describe("option-source member entity_list", () => {
  it("excludes an archived user from the resolved 'members' options", async () => {
    await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);
    const source = await prisma.optionSource.create({
      data: {
        workspaceId: wsA,
        name: "Members",
        type: "entity_list",
        entityType: "members",
        createdById: ali,
      },
    });
    const result = await resolveOptions(prisma, source.id, wsA, ali);
    if (isServiceError(result)) throw new Error(`unexpected error: ${result.error}`);
    expect(result.data.map((o) => o.value)).toEqual([ali]);
  });
});

describe("bucket.service member resolution", () => {
  it("an archived user resolves to no accessible workspaces", async () => {
    await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);
    const result = await getGroupedView(prisma, sara, {});
    expect(result.data.groups).toEqual([]);
  });
});

describe("template-instantiation random assignment", () => {
  it("never assigns a created task to an archived user", async () => {
    // The caller (ali) must be an active member of the target workspace to
    // instantiate at all (spec 078), so the pool of assignees is { ali } once
    // sara is archived. Several tasks: an unfiltered pick over { ali, sara }
    // would hand her at least one of them.
    await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);

    const template = await prisma.template.create({
      data: {
        workspaceId: wsA,
        name: "Onboarding",
        structure: {
          sections: [
            {
              key: "s1",
              name: "Section 1",
              sortOrder: 0,
              tasks: [1, 2, 3, 4, 5, 6].map((n) => ({
                key: `t${n}`, title: `Task ${n}`, status: "todo", priority: "MEDIUM", sortOrder: n - 1,
              })),
            },
          ],
        },
      },
    });

    await prisma.workspaceMember.updateMany({ where: { workspaceId: wsA, userId: ali }, data: { role: "ADMIN" } });
    const result = await instantiateTemplate(prisma, template.id, ali, {
      workspaceId: wsA,
      variables: {},
      componentChoices: {},
      assignRandomly: true,
    });
    if ("error" in result) throw new Error(`unexpected error: ${result.error}`);

    const tasks = await prisma.task.findMany({ where: { projectId: result.data.rootProject.id } });
    expect(tasks).toHaveLength(6);
    expect(tasks.some((t) => t.assigneeId === sara)).toBe(false);
    // The assignment did run: the one active member got the tasks.
    expect(tasks.every((t) => t.assigneeId === ali)).toBe(true);
  });
});
