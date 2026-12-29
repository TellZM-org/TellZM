import { prisma } from "@axon/db";
import type { Prisma } from "@prisma/client";
import { decryptCredentials } from "../lib/crypto.js";
import { getAdapter } from "../integrations/base/adapter.js";
import { applyMapping, MappingError } from "../lib/integration/field-mapper.js";
import { createWorker } from "../lib/worker-factory.js";
import { publishWorkflowEvents, type WorkflowEvent } from "../services/workflow/events.js";
import { integrationAccess, stoppedMappings } from "../services/integration.service.js";

// Ensure adapters are registered
import "../integrations/generic-rest/adapter.js";
import "../integrations/github/adapter.js";
import "../integrations/slack/adapter.js";

const ENCRYPTION_KEY = process.env["ENCRYPTION_KEY"] ?? "";

type SyncJobData = {
  integrationId: string;
  triggeredBy: string;
};

const worker = createWorker(
  "integration-sync",
  async (job) => {
    const data = job.data as SyncJobData;

    const integration = await prisma.integration.findUnique({
      where: { id: data.integrationId },
      include: { mappings: { where: { isActive: true } } },
    });

    if (!integration) {
      throw new Error(`Integration ${data.integrationId} not found`);
    }

    if (!integration.isActive) {
      return { skipped: true, reason: "Integration is inactive" };
    }

    const adapter = getAdapter(integration.provider);
    if (!adapter) {
      throw new Error(`No adapter for provider: ${integration.provider}`);
    }

    if (!ENCRYPTION_KEY) {
      throw new Error("ENCRYPTION_KEY not configured");
    }

    // Create sync log
    const syncLog = await prisma.integrationSyncLog.create({
      data: {
        integrationId: integration.id,
        direction: "INBOUND",
        recordsIn: 0,
        recordsOut: 0,
      },
    });

    let recordsIn = 0;
    let recordsOut = 0;
    const errors: Array<Record<string, unknown>> = [];

    try {
      const credentials = decryptCredentials(
        integration.credentials as string,
        ENCRYPTION_KEY,
      );
      const config = integration.config as Record<string, unknown>;

      // Fetch records from external source
      const records = await adapter.fetchRecords(config, credentials);
      recordsIn = records.length;

      // Apply each active mapping
      const inbound = integration.mappings.filter(
        (m) => m.direction === "INBOUND" || m.direction === "BIDIRECTIONAL",
      );
      // One line in the log for a mapping that may not write, not one for each record.
      const stopped = await stoppedMappings(prisma, integration, inbound);
      for (const [mappingId, error] of stopped) errors.push({ record: "all", mappingId, targetEntity: "base_table", error });
      const inboundMappings = inbound.filter((m) => !stopped.has(m.id));

      // The workflow events of this sync's table writes: published once, after the records (contracts/events.md rule 2).
      const pending: WorkflowEvent[] = [];
      // Whoever started the sync, it writes as the integration's creator, into what is open to them (specs 086 and 088).
      const access = await integrationAccess(prisma, integration);

      for (const record of records) {
        for (const mapping of inboundMappings) {
          try {
            const mappingConfig = {
              filterConditions: mapping.filterConditions as Array<{
                field: string;
                operator: string;
                value: unknown;
              }> | null,
              transformRules: mapping.transformRules as Array<{
                field: string;
                transform: "uppercase" | "lowercase" | "trim";
              }> | null,
              fieldMap: mapping.fieldMap as Record<string, string>,
              targetEntity: mapping.targetEntity,
              config: (mapping.config ?? null) as Record<string, unknown> | null,
            };

            const result = await applyMapping(
              record,
              mappingConfig,
              prisma,
              integration.workspaceId,
              { userId: integration.createdById, access },
              pending,
            );

            if (result) {
              recordsOut++;
            }
          } catch (err) {
            // MappingError carries a user-facing reason; other errors fall
            // through with their stringified message so the operator sees
            // the underlying cause in the sync log.
            const reason =
              err instanceof MappingError
                ? err.reason
                : err instanceof Error
                ? err.message
                : "Unknown error";
            errors.push({
              record: record.id,
              mappingId: mapping.id,
              targetEntity: mapping.targetEntity,
              error: reason,
            });
          }
        }
      }

      await publishWorkflowEvents(prisma, pending);

      // Update integration sync status
      await prisma.integration.update({
        where: { id: integration.id },
        data: {
          lastSyncAt: new Date(),
          syncStatus: errors.length > 0 ? "partial" : "success",
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      errors.push({ record: "global", error: message });

      await prisma.integration.update({
        where: { id: integration.id },
        data: {
          syncStatus: "failed",
        },
      });
    }

    // Update sync log
    await prisma.integrationSyncLog.update({
      where: { id: syncLog.id },
      data: {
        recordsIn,
        recordsOut,
        errors: errors.length > 0 ? (errors as unknown as Prisma.InputJsonValue) : undefined,
        completedAt: new Date(),
      },
    });

    return { recordsIn, recordsOut, errors: errors.length };
  },
  {
    concurrency: 3,
    removeOnComplete: { count: 200 },
    removeOnFail: { count: 100 },
  },
);

// Failure reporting (job name, id, attempt) lives in the worker factory (T101).

worker.on("completed", (job, result) => {
  const res = result as Record<string, unknown> | undefined;
  console.log(
    `[integration-sync-worker] Job ${job.id ?? "unknown"} completed:`,
    `in=${res?.["recordsIn"] ?? 0}, out=${res?.["recordsOut"] ?? 0}`,
  );
});

export { worker as integrationSyncWorker };
