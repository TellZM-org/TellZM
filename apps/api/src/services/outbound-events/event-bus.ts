import type { PrismaClient } from "@prisma/client";
import type { TriggerFilterTree } from "@axon/shared-types";
import { outboundEventsQueue } from "../../lib/queues.js";
import { evaluateFilterTree } from "../../lib/filter-tree-eval.js";
import { isDemoWorkspace } from "../../edition/demo.js";
import { withAbsoluteFileUrls } from "../../lib/stored-file-address.js";
import { activeWorkspaceMemberIds } from "../workspace-membership.service.js";

// Emit a platform event to every matching outbound subscription. Looks up
// active WebhookEndpoint rows where (workspaceId, subscriptionEventType)
// matches, evaluates each row's filter tree against the event data, and
// enqueues one BullMQ job per match for the delivery worker (T069/T070).
//
// IMPORTANT: this function must NEVER throw — it runs inside service handlers
// in the request path, and a failure here must not abort the underlying
// create/update operation. Errors are swallowed + logged.

export async function emitEvent(
  prisma: PrismaClient,
  workspaceId: string,
  eventType: string,
  data: unknown,
): Promise<void> {
  try {
    // Spec 078 T067 — no outbound delivery is made for events of a demo
    // sandbox workspace, even when a matching subscription row exists (e.g.
    // seeded directly or minted before the restriction shipped). The skip is
    // silent-by-design for the caller: logged once at info, no error.
    if (await isDemoWorkspace(prisma, workspaceId)) {
      // eslint-disable-next-line no-console
      console.info(
        `[outbound-events] emitEvent skipped: demo sandbox workspace=${workspaceId} event=${eventType}`,
      );
      return;
    }

    const endpoints = await prisma.webhookEndpoint.findMany({
      where: {
        workspaceId,
        subscriptionEventType: eventType,
        isActive: true,
        disabledAt: null,
      },
      select: {
        id: true,
        subscriptionFilters: true,
        createdById: true,
      },
    });

    if (endpoints.length === 0) return;
    const creatorIds = [...new Set(endpoints.flatMap(({ createdById }) => createdById ?? []))];
    const stillHere = await activeWorkspaceMemberIds(prisma, workspaceId, creatorIds);

    const now = new Date().toISOString();
    const outboundData = withAbsoluteFileUrls(data);

    for (const ep of endpoints) {
      if (ep.createdById && !stillHere.has(ep.createdById)) continue;
      const tree = ep.subscriptionFilters as TriggerFilterTree | null;
      if (!evaluateFilterTree(tree, data)) continue;

      await outboundEventsQueue.add(
        "deliver",
        {
          endpointId: ep.id,
          payload: {
            event: eventType,
            workspaceId,
            emittedAt: now,
            attemptNumber: 1,
            data: outboundData,
          },
        },
        {
          attempts: 5,
          backoff: { type: "exponential", delay: 2000 }, // 2s, 8s, 32s, 2m, 8m
          removeOnComplete: { count: 100 },
          removeOnFail: { count: 500 },
        },
      );
    }
  } catch (err) {
    // Don't let event-bus failures cascade into the calling request handler.
    // The outbound system is best-effort; the request that triggered it must
    // still succeed.
    // eslint-disable-next-line no-console
    console.error("[outbound-events] emitEvent failed", {
      workspaceId,
      eventType,
      error: err instanceof Error ? err.message : err,
    });
  }
}
