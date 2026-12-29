// Feature 074 US3 — validate variables, resolve data, render, cache, and log runs.

import type { PrismaClient } from "@prisma/client";
import type {
  FormulaDataDependency,
  InputVariableDecl,
  PreviewFormulaResult,
  VariableValidationError,
} from "@axon/shared-types";
import {
  InputVariableDeclSchema,
  FormulaDataDependencySchema,
  validateVariablesAgainstDeclared,
} from "@axon/shared-types";
import type { DetailedResult, ServiceResult } from "../../lib/service-result.js";
import { renderInSandbox } from "./formula-engine.service.js";
import { closedTables, resolveDataDependenciesResult } from "./formula-data-access.js";
import { assertCapability } from "../../edition/entitlements.js";
import {
  buildCacheKey,
  canonicalizeVariables,
  effectiveCacheTtl,
  getCached,
  setCached,
  type CacheRedis,
  type CachedFormulaRun,
} from "./formula-cache.js";
import { scheduleFormulaExecutionLog, type FormulaRunSource } from "./formula-execution-log.js";

export type { FormulaRunSource } from "./formula-execution-log.js";

export type ResolvedFormulaEndpoint = {
  id: string;
  token: string;
  workspaceId: string;
  template: string;
  declaredInputs: InputVariableDecl[];
  dataDependencies: FormulaDataDependency[] | null;
  readsPlatformData: boolean;
  currentVersion: number;
  accessMode: "public" | "authenticated";
  cacheTtlSeconds: number;
  cachePurgedAt: Date | null;
  rateLimitPerMin: number | null;
  status: string;
  publicAcknowledgedAt: Date | null;
  tableVersions: Array<{ tableId: string; updatedAt: Date }>;
};

export type FormulaRunSuccess = {
  output: string;
  version: number;
  cached: boolean;
  cacheStatus: "HIT" | "MISS" | "n/a";
};

export type FormulaRunContext = {
  source: FormulaRunSource;
  callerUserId: string | null;
  ip?: string | null;
  redis?: CacheRedis;
  /** API runs fail closed on inaccessible data reads; embeds degrade gracefully. */
  failClosedOnDataAccess?: boolean;
};

function parseDeclaredInputs(raw: unknown): InputVariableDecl[] {
  if (!Array.isArray(raw)) return [];
  const out: InputVariableDecl[] = [];
  for (const item of raw) {
    const parsed = InputVariableDeclSchema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

function parseDataDependencies(raw: unknown): FormulaDataDependency[] | null {
  if (raw == null) return null;
  if (!Array.isArray(raw)) return null;
  const out: FormulaDataDependency[] = [];
  for (const item of raw) {
    const parsed = FormulaDataDependencySchema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out.length > 0 ? out : null;
}

async function loadTableVersions(
  prisma: PrismaClient,
  dataDependencies: FormulaDataDependency[] | null,
): Promise<Array<{ tableId: string; updatedAt: Date }>> {
  if (!dataDependencies || dataDependencies.length === 0) return [];
  const tableIds = [...new Set(dataDependencies.map((d) => d.tableId))];
  const tables = await prisma.baseTable.findMany({
    where: { id: { in: tableIds }, deletedAt: null },
    select: { id: true, updatedAt: true },
  });
  return tables.map((t) => ({ tableId: t.id, updatedAt: t.updatedAt }));
}

function rowToResolved(row: {
  id: string;
  token: string;
  workspaceId: string;
  template: string;
  declaredInputs: unknown;
  dataDependencies: unknown;
  readsPlatformData: boolean;
  currentVersion: number;
  accessMode: string;
  cacheTtlSeconds: number;
  cachePurgedAt: Date | null;
  rateLimitPerMin: number | null;
  status: string;
  publicAcknowledgedAt: Date | null;
  tableVersions: Array<{ tableId: string; updatedAt: Date }>;
}): ResolvedFormulaEndpoint {
  return {
    id: row.id,
    token: row.token,
    workspaceId: row.workspaceId,
    template: row.template,
    declaredInputs: parseDeclaredInputs(row.declaredInputs),
    dataDependencies: parseDataDependencies(row.dataDependencies),
    readsPlatformData: row.readsPlatformData,
    currentVersion: row.currentVersion,
    accessMode: row.accessMode === "public" ? "public" : "authenticated",
    cacheTtlSeconds: row.cacheTtlSeconds,
    cachePurgedAt: row.cachePurgedAt,
    rateLimitPerMin: row.rateLimitPerMin,
    status: row.status,
    publicAcknowledgedAt: row.publicAcknowledgedAt,
    tableVersions: row.tableVersions,
  };
}

export type TokenResolvedFormula =
  | { access: "public"; endpoint: ResolvedFormulaEndpoint }
  | { access: "authenticated"; endpoint: ResolvedFormulaEndpoint };

/**
 * Resolve a published formula by opaque token for the public run route.
 * Returns null for unreachable endpoints (404 — no info leak).
 */
export async function resolveFormulaByToken(
  prisma: PrismaClient,
  token: string,
): Promise<TokenResolvedFormula | null> {
  const row = await prisma.formula.findFirst({
    where: { token, deletedAt: null },
  });
  if (!row) return null;
  if (row.status !== "published") return null;

  const dataDeps = parseDataDependencies(row.dataDependencies);
  const tableVersions = await loadTableVersions(prisma, dataDeps);
  const endpoint = rowToResolved({ ...row, tableVersions });

  // Public exposure on a data-reading formula is unreachable (FR-019a) — indistinguishable 404.
  if (row.readsPlatformData && row.accessMode === "public") return null;

  if (row.readsPlatformData || row.accessMode === "authenticated") {
    return { access: "authenticated", endpoint };
  }

  if (row.publicAcknowledgedAt == null) return null;
  return { access: "public", endpoint };
}

/** Load a saved formula row for the authenticated management run path. */
export async function loadFormulaForRun(
  prisma: PrismaClient,
  formulaId: string,
): Promise<ResolvedFormulaEndpoint | null> {
  const row = await prisma.formula.findFirst({
    where: { id: formulaId, deletedAt: null },
  });
  if (!row) return null;

  const dataDeps = parseDataDependencies(row.dataDependencies);
  const tableVersions = await loadTableVersions(prisma, dataDeps);
  return rowToResolved({ ...row, tableVersions });
}

function validationToServiceError(errors: VariableValidationError[]): DetailedResult<never> {
  const first = errors[0]!;
  return {
    error: "VALIDATION_ERROR",
    message: first.message,
    details: { field: first.key, code: first.code },
  };
}

function renderErrorToPreview(
  result: { code: string; message: string; line?: number },
): PreviewFormulaResult {
  return {
    error: {
      code: result.code,
      message: result.message,
      ...(result.line !== undefined ? { line: result.line } : {}),
    },
  };
}

export type { ExecutionLogInput } from "./formula-execution-log.js";
export { recordFormulaExecution, scheduleFormulaExecutionLog } from "./formula-execution-log.js";

/**
 * Core run orchestrator: validate → cache lookup → data resolve → render → cache store.
 */
export async function runPublishedFormula(
  prisma: PrismaClient,
  endpoint: ResolvedFormulaEndpoint,
  variables: Record<string, unknown>,
  ctx: FormulaRunContext,
): Promise<
  DetailedResult<FormulaRunSuccess | PreviewFormulaResult> & {
    httpStatus?: number;
    renderErrorCode?: string;
  }
> {
  const started = Date.now();

  // Spec 078 T165: the formula public API is the dataApis plan capability.
  // Gated before any cache lookup or data resolution; the formula itself is
  // kept (nothing existing is removed) and report mode only audits.
  // dedupeAudit: true — this gate runs on every anonymous run request and
  // would otherwise write one would-block audit row per request.
  const capGate = await assertCapability(prisma, { workspaceId: endpoint.workspaceId }, "dataApis", {
    actorUserId: ctx.callerUserId ?? undefined,
    dedupeAudit: true,
  });
  if (!capGate.ok) return capGate.error;

  const validationErrors = validateVariablesAgainstDeclared(
    endpoint.declaredInputs,
    variables,
  );
  if (validationErrors.length > 0) {
    const err = validationToServiceError(validationErrors);
    scheduleFormulaExecutionLog(prisma, {
      formulaId: endpoint.id,
      version: endpoint.currentVersion,
      source: ctx.source,
      outcome: "error",
      cache: "n/a",
      durationMs: Date.now() - started,
      callerId: ctx.callerUserId,
      errorCode: "VALIDATION_ERROR",
      ip: ctx.ip,
    });
    return err;
  }

  const failClosed = ctx.failClosedOnDataAccess === true;
  const callerId = ctx.callerUserId;
  if (endpoint.readsPlatformData && failClosed && !callerId) {
    scheduleFormulaExecutionLog(prisma, {
      formulaId: endpoint.id,
      version: endpoint.currentVersion,
      source: ctx.source,
      outcome: "blocked",
      cache: "n/a",
      durationMs: Date.now() - started,
      errorCode: "FORBIDDEN",
      ip: ctx.ip,
    });
    return { error: "FORBIDDEN", message: "Authentication required for data-reading formulas" };
  }

  // Before the stored result: it may come from somebody who opens more tables than this person.
  const closed = await closedTables(prisma, callerId ?? "", endpoint.dataDependencies);
  if (failClosed && closed.size > 0) {
    scheduleFormulaExecutionLog(prisma, {
      formulaId: endpoint.id,
      version: endpoint.currentVersion,
      source: ctx.source,
      outcome: "blocked",
      cache: "n/a",
      durationMs: Date.now() - started,
      callerId,
      errorCode: "FORBIDDEN",
      ip: ctx.ip,
    });
    return { error: "FORBIDDEN", message: "Caller does not have access to required platform data" };
  }

  const canonicalVars = canonicalizeVariables(variables);
  const ttl = effectiveCacheTtl(endpoint.cacheTtlSeconds);
  const cacheKey =
    ttl > 0
      ? buildCacheKey(
          {
            token: endpoint.token,
            currentVersion: endpoint.currentVersion,
            cachePurgedAt: endpoint.cachePurgedAt,
            tableVersions: endpoint.tableVersions,
            closedTables: closed,
          },
          canonicalVars,
        )
      : null;

  if (cacheKey && ctx.redis) {
    const hit = await getCached(ctx.redis, cacheKey);
    if (hit) {
      scheduleFormulaExecutionLog(prisma, {
        formulaId: endpoint.id,
        version: endpoint.currentVersion,
        source: ctx.source,
        outcome: "ok",
        cache: "hit",
        durationMs: Date.now() - started,
        callerId: ctx.callerUserId,
        ip: ctx.ip,
      });
      return {
        data: {
          output: hit.output,
          version: hit.version,
          cached: true,
          cacheStatus: "HIT",
        },
      };
    }
  }

  let merged = { ...variables };
  if (endpoint.dataDependencies && endpoint.dataDependencies.length > 0) {
    const dataResult = await resolveDataDependenciesResult(
      prisma,
      callerId ?? "",
      endpoint.dataDependencies,
      { failClosed, closed },
    );
    if (!dataResult.ok) {
      scheduleFormulaExecutionLog(prisma, {
        formulaId: endpoint.id,
        version: endpoint.currentVersion,
        source: ctx.source,
        outcome: "blocked",
        cache: "n/a",
        durationMs: Date.now() - started,
        callerId,
        errorCode: "FORBIDDEN",
        ip: ctx.ip,
      });
      return { error: "FORBIDDEN", message: dataResult.message };
    }
    merged = { ...variables, ...dataResult.data };
  }

  const renderResult = await renderInSandbox(endpoint.template, merged);
  const durationMs = Date.now() - started;

  if (!renderResult.ok) {
    const outcome =
      renderResult.code === "LIMIT_EXCEEDED" || renderResult.code === "SANDBOX_BLOCKED"
        ? "blocked"
        : "error";
    scheduleFormulaExecutionLog(prisma, {
      formulaId: endpoint.id,
      version: endpoint.currentVersion,
      source: ctx.source,
      outcome,
      cache: "n/a",
      durationMs,
      callerId: ctx.callerUserId,
      errorCode: renderResult.code,
      ip: ctx.ip,
    });
    return {
      data: renderErrorToPreview(renderResult),
      httpStatus: 422,
      renderErrorCode: renderResult.code,
    };
  }

  const body: CachedFormulaRun = {
    output: renderResult.output,
    version: endpoint.currentVersion,
  };

  if (cacheKey && ctx.redis) {
    await setCached(ctx.redis, cacheKey, body, ttl);
  }

  scheduleFormulaExecutionLog(prisma, {
    formulaId: endpoint.id,
    version: endpoint.currentVersion,
    source: ctx.source,
    outcome: "ok",
    cache: cacheKey ? "miss" : "n/a",
    durationMs,
    callerId: ctx.callerUserId,
    ip: ctx.ip,
  });

  return {
    data: {
      output: renderResult.output,
      version: endpoint.currentVersion,
      cached: false,
      cacheStatus: cacheKey ? "MISS" : "n/a",
    },
  };
}
