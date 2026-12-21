// Best-effort boot warm-up for the data-table API read path (DB pool + V8 JIT +
// Prisma query compilation). Fire-and-forget after listen — never throws.

import type { PrismaClient } from "@prisma/client";
import { listRecords } from "../base/base-record.service.js";

const WARMUP_ENDPOINT_LIMIT = 20;

export async function warmupDataTableApis(prisma: PrismaClient): Promise<void> {
  try {
    await prisma.$queryRawUnsafe("SELECT 1");

    const endpoints = await prisma.dataTableApi.findMany({
      where: { deletedAt: null, status: "active" },
      orderBy: { lastAccessedAt: { sort: "desc", nulls: "last" } },
      take: WARMUP_ENDPOINT_LIMIT,
      select: { tableId: true },
    });

    let warmed = 0;
    for (const ep of endpoints) {
      try {
        await listRecords(prisma, { kind: "custom", id: ep.tableId }, { limit: 1 });
        warmed += 1;
      } catch {
        // Per-endpoint failure must not affect boot or other endpoints.
      }
    }

    console.info(`[warmup] data-table-api: ${warmed}/${endpoints.length} endpoints`);
  } catch {
    // Entire warm-up is optional — swallow so boot never depends on it.
  }
}
