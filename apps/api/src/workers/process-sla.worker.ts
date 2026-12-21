/**
 * Process SLA escalation worker.
 *
 * Runs every 30 minutes. For each ACTIVE FormProcessInstance with an slaDeadline,
 * computes elapsed % and applies the template's slaPolicy (or DEFAULT_SLA_POLICY).
 *
 * Action kinds:
 *   - remind_assignee:      notify each currently active node's assignee
 *   - escalate_responsible: notify the template's responsible user (createdById)
 *                           — body includes the active assignee + status-page URL
 *                           so they can reassign or admin-override
 *   - flag_instance:        stamp slaBreachedAt + set status SLA_BREACHED + notify
 *                           responsible user (lands on at-risk dashboard widget)
 *
 * Each (instance, threshold) tuple fires at most once — tracked by writing a
 * `trigger: "sla_milestone"` entry into the instance's transitionLog.
 */
import { PrismaClient } from "@prisma/client";
import { processSlaQueue } from "../lib/queues.js";
import { createWorker } from "../lib/worker-factory.js";
import { fireAndForget } from "../lib/fire-and-forget.js";
import {
  notifySlaApproaching,
  notifySlaEscalation,
  notifySlaBreached,
} from "../services/form-process/notification.service.js";
import {
  DEFAULT_SLA_POLICY,
  type SlaPolicy,
  type SlaActionKind,
  type NodeState,
  type TransitionLogEntry,
  type FormProcessNodeDef,
} from "@axon/shared-types";
import { refreshIndexColumnsSafe } from "../services/form-process/search-index.js";

const prisma = new PrismaClient();

/** Status values the SLA worker should still scan. SLA_BREACHED stays in scope so
 *  later thresholds (e.g. policies that fire at 200%) can still escalate. */
const SCANNED_STATUSES = ["ACTIVE", "SLA_BREACHED"];

const worker = createWorker(
  "process-sla",
  async () => {
    const instances = await prisma.formProcessInstance.findMany({
      where: { status: { in: SCANNED_STATUSES }, slaDeadline: { not: null } },
      include: {
        template: { select: { createdById: true, name: true, slaPolicy: true } },
        workspace: { select: { slug: true } },
      },
    });

    for (const instance of instances) {
      try {
        await processOneInstance(instance);
      } catch (err) {
        console.error(`[process-sla] Instance ${instance.id} failed:`, (err as Error).message);
      }
    }
  },
  { concurrency: 1 },
);

type InstanceWithRels = Awaited<ReturnType<typeof prisma.formProcessInstance.findMany>>[number] & {
  template: { createdById: string; name: string; slaPolicy: unknown };
  workspace: { slug: string };
};

async function processOneInstance(instance: InstanceWithRels): Promise<void> {
  const policy = (instance.template.slaPolicy as SlaPolicy | null | undefined) ?? DEFAULT_SLA_POLICY;
  if (!policy.thresholds || policy.thresholds.length === 0) return;

  const deadline = instance.slaDeadline!;
  const triggered = instance.triggeredAt;
  const totalMs = deadline.getTime() - triggered.getTime();
  if (totalMs <= 0) return; // mis-configured SLA; skip rather than escalate
  const elapsedMs = Date.now() - triggered.getTime();
  const elapsedPct = (elapsedMs / totalMs) * 100;

  const log = (instance.transitionLog as TransitionLogEntry[]) ?? [];
  const sentThresholds = new Set<number>(
    log
      .filter(t => (t.trigger as unknown as string) === "sla_milestone")
      .map(t => Number(t.comment))
      .filter(n => !Number.isNaN(n)),
  );

  const wsSlug = instance.workspace.slug ?? "app";
  const responsibleUserId = instance.template.createdById;

  // Find every threshold the instance has crossed but not yet processed.
  const crossings = policy.thresholds
    .filter(t => elapsedPct >= t && !sentThresholds.has(t))
    .sort((a, b) => a - b); // fire in order so flag_instance lands last
  // Always run the per-node pass — a node SLA can breach long before the
  // instance does (that's the whole point of per-stage SLAs). Skip only the
  // instance-level threshold loop when nothing crossed.
  if (crossings.length === 0) {
    await processNodeSlas(instance, policy, wsSlug, responsibleUserId);
    return;
  }

  for (const threshold of crossings) {
    const action = policy.actions.find(a => a.threshold === threshold);
    const kinds: SlaActionKind[] = action?.kinds ?? [];
    if (kinds.length === 0) {
      // Threshold declared but no actions wired — record that we evaluated it so
      // we don't re-evaluate forever, but skip the side effects.
      await markThresholdProcessed(instance.id, threshold, log, "no_actions_configured");
      continue;
    }

    // Resolve currently active nodes once per threshold pass.
    const nodeStates = (instance.nodeStates as NodeState[]) ?? [];
    const activeStates = nodeStates.filter(s => s.status === "active" && !!s.assigneeId);
    const nodeDefs = (await getNodeDefs(instance.templateId)) ?? [];

    for (const kind of kinds) {
      if (kind === "remind_assignee") {
        for (const ns of activeStates) {
          const node = nodeDefs.find(n => n.ref === ns.ref);
          await notifySlaApproaching(
            prisma,
            ns.assigneeId!,
            threshold,
            node?.label ?? ns.ref,
            node?.labelAr,
            instance.id,
            instance.template.name,
            wsSlug,
          );
        }
      } else if (kind === "escalate_responsible") {
        const blockingNodes = await Promise.all(
          activeStates.map(async ns => {
            const node = nodeDefs.find(n => n.ref === ns.ref);
            const assigneeName = ns.assigneeId
              ? (await prisma.user.findUnique({ where: { id: ns.assigneeId }, select: { name: true, email: true } }))
                ?.name ?? null
              : null;
            return { label: node?.label ?? ns.ref, assigneeName };
          }),
        );
        await notifySlaEscalation(
          prisma, responsibleUserId, threshold, blockingNodes, instance.id, instance.template.name, wsSlug,
        );
      } else if (kind === "flag_instance") {
        // Idempotent flag: only flip status/timestamp once. Re-running the worker
        // after a manual cancel/complete won't undo it.
        if (instance.status !== "SLA_BREACHED") {
          await prisma.formProcessInstance.update({
            where: { id: instance.id },
            data: { status: "SLA_BREACHED", slaBreachedAt: new Date() },
          });
          instance.status = "SLA_BREACHED";
          await refreshIndexColumnsSafe(prisma, { instanceId: instance.id });
        }
        await notifySlaBreached(
          prisma, responsibleUserId, threshold, instance.id, instance.template.name, wsSlug,
        );
      }
    }

    await markThresholdProcessed(instance.id, threshold, log, "");
  }

  // ─── Per-stage SLA pass ────────────────────────────────────
  // Instance-level escalation just ran; now do the same per active node that
  // has its own slaHours set. A node breach fires independently of the
  // instance-level budget — that's the point of node SLAs.
  await processNodeSlas(instance, policy, wsSlug, responsibleUserId);
}

/**
 * Per-node SLA pass. Mutates instance.nodeStates in-place to record
 * slaNotificationsSent dedupe markers and persists the change.
 */
async function processNodeSlas(
  instance: InstanceWithRels,
  policy: SlaPolicy,
  wsSlug: string,
  responsibleUserId: string,
): Promise<void> {
  const nodeDefs = (await getNodeDefs(instance.templateId)) ?? [];
  const nodeStates = (instance.nodeStates as NodeState[]) ?? [];
  let mutated = false;

  for (const ns of nodeStates) {
    if (ns.status !== "active" || !ns.activatedAt || !ns.assigneeId) continue;
    const node = nodeDefs.find(n => n.ref === ns.ref);
    if (!node?.slaHours || node.slaHours <= 0) continue;

    const slaMs = node.slaHours * 3600000;
    const elapsedMs = Date.now() - new Date(ns.activatedAt).getTime();
    const elapsedPct = (elapsedMs / slaMs) * 100;

    const sent = new Set<number>(ns.slaNotificationsSent ?? []);
    const crossings = policy.thresholds
      .filter(t => elapsedPct >= t && !sent.has(t))
      .sort((a, b) => a - b);
    if (crossings.length === 0) continue;

    for (const threshold of crossings) {
      const action = policy.actions.find(a => a.threshold === threshold);
      const kinds: SlaActionKind[] = action?.kinds ?? [];
      for (const kind of kinds) {
        if (kind === "remind_assignee") {
          await notifySlaApproaching(
            prisma, ns.assigneeId,
            threshold,
            // Tag so the assignee knows this is the per-stage SLA, not the overall.
            `${node.label} (stage SLA)`,
            node.labelAr ? `${node.labelAr} (مهلة المرحلة)` : undefined,
            instance.id, instance.template.name, wsSlug,
          );
        } else if (kind === "escalate_responsible") {
          const assignee = await prisma.user.findUnique({
            where: { id: ns.assigneeId }, select: { name: true },
          });
          await notifySlaEscalation(
            prisma, responsibleUserId, threshold,
            [{ label: `${node.label} (stage SLA: ${node.slaHours}h)`, assigneeName: assignee?.name ?? null }],
            instance.id, instance.template.name, wsSlug,
          );
        } else if (kind === "flag_instance") {
          // Flag the *instance* even when only a stage breached — the at-risk
          // dashboard widget surfaces the blocking-stage label so the cause is
          // still legible, and we don't need a separate node-flagged state.
          if (instance.status !== "SLA_BREACHED") {
            await prisma.formProcessInstance.update({
              where: { id: instance.id },
              data: { status: "SLA_BREACHED", slaBreachedAt: new Date() },
            });
            instance.status = "SLA_BREACHED";
            await refreshIndexColumnsSafe(prisma, { instanceId: instance.id });
          }
          await notifySlaBreached(
            prisma, responsibleUserId, threshold,
            instance.id, instance.template.name, wsSlug,
          );
        }
      }
      sent.add(threshold);
    }

    ns.slaNotificationsSent = [...sent].sort((a, b) => a - b);
    mutated = true;
  }

  if (mutated) {
    await prisma.formProcessInstance.update({
      where: { id: instance.id },
      data: { nodeStates: nodeStates as unknown as object },
    });
    await refreshIndexColumnsSafe(prisma, { instanceId: instance.id });
  }
}

/** Memoised template-node lookup — avoids one query per threshold per instance. */
const nodeDefCache = new Map<string, { defs: FormProcessNodeDef[]; expiresAt: number }>();
const NODE_DEF_TTL_MS = 60_000;
async function getNodeDefs(templateId: string): Promise<FormProcessNodeDef[] | null> {
  const cached = nodeDefCache.get(templateId);
  if (cached && cached.expiresAt > Date.now()) return cached.defs;
  const t = await prisma.formProcessTemplate.findUnique({
    where: { id: templateId },
    select: { nodes: true },
  });
  if (!t) return null;
  const defs = (t.nodes as FormProcessNodeDef[]) ?? [];
  nodeDefCache.set(templateId, { defs, expiresAt: Date.now() + NODE_DEF_TTL_MS });
  return defs;
}

/** Append the dedupe marker to transitionLog so this threshold won't fire again. */
async function markThresholdProcessed(
  instanceId: string,
  threshold: number,
  existingLog: TransitionLogEntry[],
  note: string,
): Promise<void> {
  const updatedLog = [
    ...existingLog,
    {
      fromRef: "_sla",
      toRef: "_sla",
      kind: "skip" as const,
      trigger: "sla_milestone" as const,
      firedAt: new Date().toISOString(),
      byUserId: "system",
      comment: String(threshold),
      ...(note ? { note } : {}),
    } as unknown as TransitionLogEntry,
  ];
  await prisma.formProcessInstance.update({
    where: { id: instanceId },
    data: { transitionLog: updatedLog as unknown as object },
  });
  // Mutate the in-memory log too so the next threshold in this pass sees it
  // (prevents double-sending if a single run crosses two thresholds at once).
  existingLog.push(updatedLog[updatedLog.length - 1]!);
}

// Schedule the repeatable check every 30 minutes. BullMQ deduplicates by jobId.
fireAndForget(processSlaQueue.add("check-sla", {}, {
  jobId: "process-sla-recurring",
  repeat: { every: 30 * 60 * 1000 },
  removeOnComplete: 10,
  removeOnFail: 10,
}), "process-sla:boot-schedule");

export default worker;

// Exported so a test or admin route can run a single pass on demand.
export async function runSlaPassNow(): Promise<{ scanned: number }> {
  const instances = await prisma.formProcessInstance.findMany({
    where: { status: { in: SCANNED_STATUSES }, slaDeadline: { not: null } },
    include: {
      template: { select: { createdById: true, name: true, slaPolicy: true } },
      workspace: { select: { slug: true } },
    },
  });
  for (const instance of instances) {
    try { await processOneInstance(instance); }
    catch (err) { console.error(`[process-sla] (manual) Instance ${instance.id} failed:`, (err as Error).message); }
  }
  return { scanned: instances.length };
}
