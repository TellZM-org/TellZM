// Feature 074 T025 — shared execution log writer (FR-021).

import type { PrismaClient } from "@prisma/client";

export type FormulaRunSource = "playground" | "page" | "wiki" | "api";

export type ExecutionLogInput = {
  formulaId: string;
  version: number;
  source: FormulaRunSource;
  outcome: "ok" | "error" | "blocked";
  cache: "hit" | "miss" | "n/a";
  durationMs: number;
  callerId?: string | null;
  errorCode?: string | null;
  ip?: string | null;
};

/** Best-effort usage counters + execution log (FR-021). */
export async function recordFormulaExecution(
  prisma: PrismaClient,
  ctx: ExecutionLogInput,
): Promise<void> {
  try {
    await prisma.formula.update({
      where: { id: ctx.formulaId },
      data: { requestCount: { increment: 1 }, lastAccessedAt: new Date() },
    });
  } catch {
    /* telemetry-adjacent */
  }

  try {
    await prisma.formulaExecutionLog.create({
      data: {
        formulaId: ctx.formulaId,
        version: ctx.version,
        source: ctx.source,
        outcome: ctx.outcome,
        cache: ctx.cache,
        durationMs: ctx.durationMs,
        callerId: ctx.callerId ?? null,
        errorCode: ctx.errorCode ?? null,
        ip: ctx.ip ?? null,
      },
    });
  } catch {
    /* telemetry-adjacent */
  }
}

/** Fire-and-forget wrapper — never blocks or fails the caller's hot path. */
export function scheduleFormulaExecutionLog(
  prisma: PrismaClient,
  ctx: ExecutionLogInput,
): void {
  void recordFormulaExecution(prisma, ctx).catch(() => {
    /* telemetry-adjacent */
  });
}
