/**
 * Three-stage workspace duplication.
 *
 *   Stage 1 — Plan:    validate target Company + slug + source workspace
 *   Stage 2 — Create:  one transaction; new Workspace + each cloner.create
 *   Stage 3 — Rewrite: separate transactions; cloner.rewrite for each
 *                      cloner that owns cross-references
 *
 * Cloners self-register via `cloners.push(...)` at module load. Adding a
 * new entity type means writing a new cloner file and importing it from
 * `register-cloners.ts`.
 */
import type { Job } from "bullmq";
import type { PrismaClient } from "@prisma/client";
import type { DuplicateRequest, JobState, IdRegistry, ClonerModule, DuplicationReport } from "./types.js";
import { PLAN_LIMIT_EXCEEDED } from "@axon/shared-types";
import { authorizeDuplication, PROJECTS_CLOSED_MESSAGE } from "./access.js";
import { assertDuplicationPreflight } from "./preflight.js";
import { scheduleSeatSync } from "../../edition/entitlements.js";

export const cloners: ClonerModule[] = [];

export async function runDuplication(
  prisma: PrismaClient,
  job: Job<DuplicateRequest, JobState>,
): Promise<JobState> {
  const req = job.data;
  const jobId = job.id ?? `wsdup_${Math.random().toString(36).slice(2, 14)}`;
  const registry: IdRegistry = new Map();
  const report: DuplicationReport = { skippedMembers: [], droppedLinks: [] };

  await job.updateProgress({ entitiesTotal: cloners.length, entitiesDone: 0 });

  // ─── Stage 0 — Re-authorise the actor (spec 078 T205) ─────────────────
  //
  // The route judged the actor's rights when the job was ENQUEUED; a job can
  // sit in the queue well past that. Whoever starts the run must still be an
  // owner/admin of the source and an admin of the target company — otherwise
  // someone demoted while the job waited would become the owner of the copy.
  // The answers match authorizeDuplication's caller mapping: "not_found" is
  // the same body as a missing entity, "forbidden" names the demotion.
  const authz = await authorizeDuplication(prisma, {
    sourceWorkspaceId: req.sourceWorkspaceId,
    targetCompanyId: req.targetCompanyId,
    actorId: req.actorId,
  });
  if (authz !== "ok") {
    return {
      jobId,
      status: "failed",
      progress: { entitiesTotal: cloners.length, entitiesDone: 0 },
      error:
        authz === "not_found"
          ? { code: "NOT_FOUND", message: "Source workspace or target company not found" }
          : {
              code: "FORBIDDEN",
              message: authz === "projects_closed" ? PROJECTS_CLOSED_MESSAGE : "The actor no longer has access to duplicate this workspace",
            },
    };
  }

  // ─── Stage 1 — Plan ────────────────────────────────────────────────────
  const source = await prisma.workspace.findUnique({
    where: { id: req.sourceWorkspaceId },
    include: { company: true },
  });
  if (!source || source.deletedAt) {
    return {
      jobId,
      status: "failed",
      progress: { entitiesTotal: cloners.length, entitiesDone: 0 },
      error: { code: "NOT_FOUND", message: "Source workspace not found" },
    };
  }
  const target = await prisma.company.findUnique({ where: { id: req.targetCompanyId } });
  if (!target || target.deletedAt) {
    return {
      jobId,
      status: "failed",
      progress: { entitiesTotal: cloners.length, entitiesDone: 0 },
      error: { code: "NOT_FOUND", message: "Target company not found" },
    };
  }
  const slug = req.newSlug ?? `${source.slug}-copy-${Date.now()}`;
  const dup = await prisma.workspace.findFirst({ where: { slug } });
  if (dup) {
    return {
      jobId,
      status: "failed",
      progress: { entitiesTotal: cloners.length, entitiesDone: 0 },
      error: { code: "SLUG_CONFLICT", message: `Slug "${slug}" is already in use` },
    };
  }

  const preflight = await assertDuplicationPreflight(prisma, req, req.actorId);
  if (!preflight.ok) {
    const planErr = preflight.error;
    return {
      jobId,
      status: "failed",
      progress: { entitiesTotal: cloners.length, entitiesDone: 0 },
      error: {
        code: planErr.error === PLAN_LIMIT_EXCEEDED ? PLAN_LIMIT_EXCEEDED : planErr.error,
        message: planErr.message,
      },
    };
  }

  // ─── Stage 2 — Create ──────────────────────────────────────────────────
  let newWorkspaceId: string;
  try {
    newWorkspaceId = await prisma.$transaction(async (tx) => {
      const created = await tx.workspace.create({
        data: {
          name: req.newName,
          slug,
          companyId: req.targetCompanyId,
          timezone: source.timezone,
        },
      });
      let done = 0;
      for (const cloner of cloners) {
        await cloner.create(tx, req, registry, created.id, report);
        done++;
        await job.updateProgress({ entitiesTotal: cloners.length, entitiesDone: done });
      }
      return created.id;
    });
  } catch (err) {
    return {
      jobId,
      status: "failed",
      progress: { entitiesTotal: cloners.length, entitiesDone: 0 },
      error: { code: "STAGE2_FAILED", message: err instanceof Error ? err.message : "unknown" },
    };
  }

  // ─── Stage 3 — Rewrite ─────────────────────────────────────────────────
  let partial = false;
  for (const cloner of cloners) {
    if (!cloner.rewrite) continue;
    try {
      await prisma.$transaction(async (tx) => {
        await cloner.rewrite!(tx, req, registry, newWorkspaceId, report);
      });
    } catch {
      partial = true;
      // Stage 3 errors are non-fatal; the workspace exists. The job report
      // surfaces the partial state via status='partial_rewrites'.
    }
  }

  // Audit log for the duplicate event
  try {
    await prisma.permissionAuditLog.create({
      data: {
        workspaceId: newWorkspaceId,
        actorId: req.actorId,
        action: "UPDATE",
        subjectType: "USER",
        subjectId: req.actorId,
        resourceType: "WORKSPACE",
        resourceId: newWorkspaceId,
        roleAction: "workspace_duplicated",
        after: {
          sourceWorkspaceId: req.sourceWorkspaceId,
          targetCompanyId: req.targetCompanyId,
          skippedMembers: report.skippedMembers.length,
          droppedLinks: report.droppedLinks.length,
          partial,
        },
      },
    });
  } catch {
    // Audit failure shouldn't fail the duplicate
  }

  await scheduleSeatSync(req.targetCompanyId);

  return {
    jobId,
    status: partial ? "partial_rewrites" : "completed",
    progress: { entitiesTotal: cloners.length, entitiesDone: cloners.length },
    result: { newWorkspaceId, report },
  };
}
