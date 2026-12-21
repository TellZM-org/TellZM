import type { PrismaClient } from "@prisma/client";
import type { PreviewFormulaInput, PreviewFormulaResult } from "@axon/shared-types";
import { renderInSandbox } from "./formula-engine.service.js";
import { resolveDataDependencies } from "./formula-data-access.js";
import { hasCapability } from "../permission-resolver.service.js";
import { scheduleFormulaExecutionLog } from "./formula-execution-log.js";

/**
 * Merge user-supplied sample variables with caller-scoped data reads.
 *
 * Data dependency aliases win on key collision: a user variable cannot silently
 * shadow a declared data read (FR-006a/b). Non-conflicting user keys are kept.
 */
function mergePreviewVariables(
  userVariables: Record<string, unknown>,
  dataResolved: Record<string, unknown>,
): Record<string, unknown> {
  return { ...userVariables, ...dataResolved };
}

type PreviewLogContext = {
  formulaId: string;
  version: number;
  callerUserId: string;
  ip?: string | null;
};

function schedulePreviewExecutionLog(
  prisma: PrismaClient,
  ctx: PreviewLogContext,
  result: PreviewFormulaResult,
  durationMs: number,
): void {
  const outcome =
    "output" in result
      ? "ok"
      : result.error.code === "LIMIT_EXCEEDED" || result.error.code === "SANDBOX_BLOCKED"
        ? "blocked"
        : "error";

  scheduleFormulaExecutionLog(prisma, {
    formulaId: ctx.formulaId,
    version: ctx.version,
    source: "playground",
    outcome,
    cache: "n/a",
    durationMs,
    callerId: ctx.callerUserId,
    errorCode: "output" in result ? null : result.error.code,
    ip: ctx.ip,
  });
}

async function resolvePreviewLogContext(
  prisma: PrismaClient,
  callerUserId: string,
  formulaId: string,
): Promise<PreviewLogContext | null> {
  const row = await prisma.formula.findFirst({
    where: { id: formulaId, deletedAt: null },
    select: { id: true, currentVersion: true, workspaceId: true },
  });
  if (!row) return null;

  const canView = await hasCapability(prisma, callerUserId, row.workspaceId, "view_formulas");
  if (!canView) return null;

  return { formulaId: row.id, version: row.currentVersion, callerUserId };
}

/** Render an unsaved template as the caller — never persists. */
export async function previewFormula(
  prisma: PrismaClient,
  callerUserId: string,
  input: PreviewFormulaInput,
  opts?: { ip?: string | null },
): Promise<PreviewFormulaResult> {
  const started = Date.now();
  const userVariables = input.variables ?? {};

  let merged = userVariables;
  if (input.dataDependencies && input.dataDependencies.length > 0) {
    const dataResolved = await resolveDataDependencies(
      prisma,
      callerUserId,
      input.dataDependencies,
    );
    merged = mergePreviewVariables(userVariables, dataResolved);
  }

  const result = await renderInSandbox(input.template, merged);
  const durationMs = Date.now() - started;

  const payload: PreviewFormulaResult =
    result.ok
      ? { output: result.output }
      : {
          error: {
            code: result.code,
            message: result.message,
            ...(result.line !== undefined ? { line: result.line } : {}),
          },
        };

  if (input.formulaId) {
    void resolvePreviewLogContext(prisma, callerUserId, input.formulaId)
      .then((logCtx) => {
        if (logCtx) {
          schedulePreviewExecutionLog(
            prisma,
            { ...logCtx, ip: opts?.ip },
            payload,
            durationMs,
          );
        }
      })
      .catch(() => {
        /* telemetry-adjacent */
      });
  }

  return payload;
}
