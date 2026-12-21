/**
 * Spec 078 T205 — the duplication worker re-checks the actor's access when a
 * queued job starts.
 *
 * A job sits in the BullMQ queue for as long as Redis keeps it; the actor's
 * rights were judged only at enqueue time (workspace-duplicate.route.ts). An
 * owner demoted — or removed — while the job waits must not become the owner
 * of the copy: runDuplication now calls authorizeDuplication (the same rule
 * the route applies, H3) at the start of the run and fails the job otherwise.
 *
 * The file imports run.ts WITHOUT register-cloners.js, so `cloners` is empty:
 * a permitted run creates the workspace row only, which keeps the control fast.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Job } from "bullmq";
import type { DuplicateRequest } from "../types.js";
import { prisma } from "../../../__tests__/setup.js";
import { runDuplication } from "../run.js";

const sfx = (): string => Math.random().toString(36).slice(2, 9);

type World = {
  companyId: string;
  workspaceId: string;
  actorId: string;
};

async function seed(): Promise<World> {
  const s = sfx();
  const actor = await prisma.user.create({
    data: { clerkId: `c_dup_run_${s}`, email: `dup-run-${s}@local`, name: "Dup Actor" },
  });
  const ws = await prisma.workspace.create({
    data: {
      name: `WS dup run ${s}`,
      slug: `ws-dup-run-${s}`,
      company: {
        create: {
          name: `Co dup ${s}`,
          slug: `co-dup-${s}`,
          members: { create: { userId: actor.id, role: "ADMIN", isActive: true } },
        },
      },
      members: { create: { userId: actor.id, role: "OWNER", isActive: true } },
    },
    include: { company: true },
  });
  return { companyId: ws.company.id, workspaceId: ws.id, actorId: actor.id };
}

function req(w: World): DuplicateRequest {
  return {
    sourceWorkspaceId: w.workspaceId,
    targetCompanyId: w.companyId,
    actorId: w.actorId,
    newName: "The Copy",
    entities: {
      roles: "skip",
      members: "skip",
      teams: "skip",
      projects: "skip",
      tables: "skip",
      processes: "skip",
      pages: "skip",
      forms: "skip",
      workflows: "skip",
      custom_fields: "skip",
      tags: "skip",
      calendars: "skip",
      apps: "skip",
      whiteboards: "skip",
    },
  };
}

function job(w: World): Job<DuplicateRequest> {
  return {
    id: `job_${sfx()}`,
    data: req(w),
    updateProgress: vi.fn(async () => undefined),
  } as never;
}

describe("runDuplication re-authorises the actor when the queued job starts (T205)", () => {
  let w: World;
  beforeEach(async () => {
    w = await seed();
  });

  it("an actor demoted to MEMBER of the source while queued: job fails, nothing is created", async () => {
    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: w.workspaceId, userId: w.actorId } },
      data: { role: "MEMBER" },
    });

    const state = await runDuplication(prisma, job(w));

    expect(state.status).toBe("failed");
    expect(state.error?.code).toBe("FORBIDDEN");
    expect(await prisma.workspace.count({ where: { name: "The Copy" } })).toBe(0);
  });

  it("an actor removed from the source while queued: job fails as not found", async () => {
    await prisma.workspaceMember.delete({
      where: { workspaceId_userId: { workspaceId: w.workspaceId, userId: w.actorId } },
    });

    const state = await runDuplication(prisma, job(w));

    expect(state.status).toBe("failed");
    expect(state.error?.code).toBe("NOT_FOUND");
    expect(await prisma.workspace.count({ where: { name: "The Copy" } })).toBe(0);
  });

  it("an actor demoted in the TARGET company while queued: job fails, nothing is created", async () => {
    await prisma.companyMember.update({
      where: { companyId_userId: { companyId: w.companyId, userId: w.actorId } },
      data: { role: "MEMBER" },
    });

    const state = await runDuplication(prisma, job(w));

    expect(state.status).toBe("failed");
    expect(state.error?.code).toBe("NOT_FOUND");
    expect(await prisma.workspace.count({ where: { name: "The Copy" } })).toBe(0);
  });

  it("control: an actor who still owns the source and administers the company completes the run", async () => {
    const state = await runDuplication(prisma, job(w));

    expect(state.status).toBe("completed");
    const copy = await prisma.workspace.findFirstOrThrow({ where: { name: "The Copy" } });
    expect(copy.companyId).toBe(w.companyId);
  });
});
