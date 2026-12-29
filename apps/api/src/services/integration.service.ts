import type { PrismaClient, Prisma } from "@prisma/client";
import { encryptCredentials, decryptCredentials, encryptString } from "../lib/crypto.js";
import { checkOutboundUrl } from "../lib/safe-fetch.js";
import { hasCapability } from "./permission-resolver.service.js";
import { checkPermission } from "./permission-check.js";
import { getAdapter } from "../integrations/base/adapter.js";
import { integrationSyncQueue } from "../lib/queues.js";
import { assertCanCreate, assertCapability } from "../edition/entitlements.js";
import { visibleDeliveries, type VisibleDelivery } from "./outbound-events/event-access.js";
import { networkFailure } from "../lib/network-failure.js";
import { getProjectAccess, type ProjectAccess } from "./project-access/index.js";
import { changeAddress } from "./workflow/address-change.service.js";
import { successorOf } from "./workflow/owner-left.service.js";
import { isActiveWorkspaceMember } from "./workspace-membership.service.js";
import { administratorWhere } from "./administrators.js";
import { stoppedMakers } from "./space/maker-right.service.js";
import { spaceWriteRefusal } from "./space/space-permissions.service.js";
import { tellStopped } from "./stopped-notice.service.js";

/**
 * The projects an integration may write to (spec 086, R17): those its creator can open. An integration goes on when its
 * creator leaves; then it reaches what the workspace owner can open, as a workflow does.
 */
export async function integrationAccess(
  prisma: PrismaClient,
  { createdById, workspaceId }: { createdById: string; workspaceId: string },
): Promise<ProjectAccess> {
  const creatorIsHere = await isActiveWorkspaceMember(prisma, workspaceId, createdById);
  const userId = creatorIsHere ? createdById : ((await successorOf(prisma, workspaceId, createdById)) ?? createdById);
  return getProjectAccess(prisma, userId, workspaceId);
}

/**
 * The mappings that cannot write into their table any more, because the integration's creator lost the role in its space
 * (spec 088). Asked once before a sync; the creator is told.
 */
export async function stoppedMappings<M extends { id: string; targetEntity: string; config: Prisma.JsonValue }>(
  prisma: PrismaClient,
  integration: { id: string; createdById: string; workspaceId: string; name: string },
  mappings: readonly M[],
): Promise<Map<string, string>> {
  const rows = mappings.flatMap((mapping) => {
    const tableId = mapping.targetEntity === "base_table" ? (mapping.config as { baseTableId?: unknown } | null)?.baseTableId : undefined;
    return typeof tableId === "string" ? [{ mappingId: mapping.id, tableId, makerId: integration.createdById }] : [];
  });
  const stopped = new Map<string, string>();
  for (const [{ mappingId, tableId }, answer] of await stoppedMakers(prisma, rows)) {
    if (answer === null) continue;
    stopped.set(mappingId, answer.message);
    await tellIntegrationStopped(prisma, integration, tableId, answer.message);
  }
  return stopped;
}

/** The creator learns it, and the people who can give the role back or set the integration up again. */
export async function tellIntegrationStopped(
  prisma: PrismaClient,
  integration: { id: string; createdById: string; workspaceId: string; name: string },
  tableId: string,
  message: string,
): Promise<void> {
  const admins = await prisma.workspaceMember.findMany({ where: administratorWhere(integration.workspaceId), select: { userId: true } });
  await tellStopped(prisma, {
    typeKey: "integration.stopped",
    key: `${integration.id}:${tableId}`,
    userIds: [integration.createdById, ...admins.map((admin) => admin.userId)],
    workspaceId: integration.workspaceId,
    title: `The integration "${integration.name}" stopped`,
    body: `${message} It writes again when the role is given back.`,
    data: { integrationId: integration.id, tableId },
  });
}

/**
 * Spec 078 T225 / T239 item 2 — read ENCRYPTION_KEY at CALL time and check
 * its format. The old module-level `const ENCRYPTION_KEY = process.env[...]`
 * was captured at import, so a key set later in a running process was not
 * seen by updateIntegration and testConnection (createIntegration already
 * re-read the env — the paths disagreed). The format check (64 hex
 * characters — what lib/crypto's AES-256-GCM requires) turns what used to be
 * a deep throw inside encryptCredentials into a CONFIG_ERROR the route can
 * answer with.
 */
function encryptionKey(): string | null {
  const key = process.env["ENCRYPTION_KEY"] ?? "";
  if (!/^[0-9a-fA-F]{64}$/.test(key)) return null;
  return key;
}

// ─── Webhook endpoint response helpers ─────────────────────────

/**
 * Remove the encrypted signing secret from a WebhookEndpoint row being
 * returned to a client (spec 078 follow-up). `secretEnc` is server-internal.
 * The plain `secret` stays in the row; listWebhookEndpoints masks it for
 * callers who may not edit endpoints.
 */
function stripSecretEnc<T extends { secretEnc?: string | null }>(
  row: T,
): Omit<T, "secretEnc"> {
  const { secretEnc: _secretEnc, ...rest } = row;
  return rest;
}

let cutoverDateWarned = false;

/**
 * The announced date unsigned inbound webhook requests stop being accepted,
 * read from WEBHOOK_SIGNATURE_CUTOVER_DATE. An invalid value is treated as
 * unset and logged once (not once per request).
 */
export function readSignatureCutoverDate(): string | null {
  const raw = process.env["WEBHOOK_SIGNATURE_CUTOVER_DATE"];
  if (!raw) return null;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    if (!cutoverDateWarned) {
      // eslint-disable-next-line no-console
      console.warn(
        "[integrations] WEBHOOK_SIGNATURE_CUTOVER_DATE is not a valid date — treating it as unset",
      );
      cutoverDateWarned = true;
    }
    return null;
  }
  return parsed.toISOString();
}

// ─── Helpers ──────────────────────────────────────────────────

async function verifyWorkspaceMembership(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
) {
  return prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId }, isActive: true, workspace: { deletedAt: null } },
  });
}

const NO_INTEGRATION = { error: "NOT_FOUND" as const, message: "Integration not found" };
const NEEDS_MANAGE_INTEGRATIONS = { error: "FORBIDDEN" as const, message: 'You need the right "Manage Integrations".' };

/** "manage" is every change, test and sync: one right for all of them, whatever the type of the member (spec 088). */
async function verifyIntegrationAccess(
  prisma: PrismaClient,
  integrationId: string,
  userId: string,
  purpose: "read" | "manage",
) {
  const integration = await prisma.integration.findUnique({
    where: { id: integrationId },
    select: { id: true, workspaceId: true, provider: true },
  });
  if (!integration) return NO_INTEGRATION;

  const member = await verifyWorkspaceMembership(
    prisma,
    integration.workspaceId,
    userId,
  );
  if (!member) return NO_INTEGRATION;
  if (purpose === "manage" && !(await hasCapability(prisma, userId, integration.workspaceId, "manage_integrations")))
    return NEEDS_MANAGE_INTEGRATIONS;

  return { integration };
}

// ─── Integration CRUD ──────────────────────────────────────────

/**
 * Spec 078 T218 — judge a generic-REST config's URL at SAVE time. The adapter
 * requests exactly `baseUrl + endpoint` (see integrations/generic-rest), so
 * that exact concatenation is what is checked; checking `baseUrl` alone would
 * miss a private address smuggled through endpoint ("@10.0.0.5/x"). A literal
 * private address is refused; a host NAME is accepted here and judged at
 * connect time by safeRequest. Non-generic-REST configs without a baseUrl are
 * not touched.
 *
 * Spec 078 T225 / T239 item 1 — an EMPTY baseUrl no longer skips the check:
 * `baseUrl + endpoint` is exactly what will be requested, so a full URL
 * carried in `endpoint` (baseUrl empty) is judged here too. Only a completely
 * empty composition is left alone.
 */
function validateRestConfigUrl(
  config: Record<string, unknown> | null | undefined,
): { ok: true } | { ok: false; message: string } {
  if (!config || typeof config !== "object") return { ok: true };
  const baseUrl = typeof config["baseUrl"] === "string" ? config["baseUrl"] : "";
  const endpoint = typeof config["endpoint"] === "string" ? config["endpoint"] : "";
  const url = `${baseUrl}${endpoint}`;
  if (url.length === 0) return { ok: true };
  const check = checkOutboundUrl(url);
  return check.ok ? { ok: true } : { ok: false, message: check.message };
}

export async function createIntegration(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  data: {
    provider: string;
    name: string;
    config: Record<string, unknown>;
    credentials: Record<string, unknown>;
  },
) {
  const member = await verifyWorkspaceMembership(prisma, workspaceId, userId);
  if (!member) return { error: "FORBIDDEN" as const, message: "Not a workspace member" };
  if (member.role === "GUEST")
    return { error: "FORBIDDEN" as const, message: "Insufficient permissions" };

  // Spec 078 T218 — refuse a private-address URL while the user is typing it.
  const urlCheck = validateRestConfigUrl(data.config);
  if (!urlCheck.ok) return { error: "VALIDATION_ERROR" as const, message: urlCheck.message };

  const gate = await assertCanCreate(prisma, { workspaceId }, "integration", { actorUserId: userId });
  if (!gate.ok) return gate.error;

  const encKey = encryptionKey();
  if (!encKey) {
    return {
      error: "CONFIG_ERROR" as const,
      message: "ENCRYPTION_KEY not configured (it must be a 64-hex-character string)",
    };
  }

  const encryptedCreds = encryptCredentials(data.credentials, encKey);

  const integration = await prisma.integration.create({
    data: {
      workspaceId,
      provider: data.provider as Prisma.EnumIntegrationProviderFieldUpdateOperationsInput["set"] & string,
      name: data.name,
      config: data.config as Prisma.InputJsonValue,
      credentials: encryptedCreds as unknown as Prisma.InputJsonValue,
      createdById: userId,
      isActive: true,
    },
    include: { mappings: true },
  });

  // Strip credentials from response
  const { credentials: _creds, ...safe } = integration;
  return { data: safe };
}

export async function updateIntegration(
  prisma: PrismaClient,
  integrationId: string,
  userId: string,
  data: {
    name?: string;
    config?: Record<string, unknown>;
    credentials?: Record<string, unknown>;
    isActive?: boolean;
    /** ISO date to archive, `null` to unarchive. */
    archivedAt?: string | Date | null;
  },
) {
  const access = await verifyIntegrationAccess(prisma, integrationId, userId, "manage");
  if ("error" in access) return access;

  // Spec 078 T218 — same save-time URL check on a config patch (a patch
  // REPLACES config wholesale, so the patched object alone is checked).
  if (data.config !== undefined) {
    const urlCheck = validateRestConfigUrl(data.config);
    if (!urlCheck.ok) return { error: "VALIDATION_ERROR" as const, message: urlCheck.message };
  }

  const updateData: Record<string, unknown> = {};
  if (data.name !== undefined) updateData["name"] = data.name;
  if (data.config !== undefined) updateData["config"] = data.config;
  if (data.isActive !== undefined) updateData["isActive"] = data.isActive;
  if (data.archivedAt !== undefined) {
    updateData["archivedAt"] =
      data.archivedAt === null ? null : new Date(data.archivedAt);
  }

  if (data.credentials !== undefined) {
    const encKey = encryptionKey();
    if (!encKey) {
      return {
        error: "CONFIG_ERROR" as const,
        message: "ENCRYPTION_KEY not configured (it must be a 64-hex-character string)",
      };
    }
    updateData["credentials"] = encryptCredentials(
      data.credentials,
      encKey,
    );
  }

  const integration = await prisma.integration.update({
    where: { id: integrationId },
    data: updateData as Prisma.IntegrationUpdateInput,
    include: { mappings: true },
  });

  const { credentials: _creds, ...safe } = integration;
  return { data: safe };
}

export async function deleteIntegration(
  prisma: PrismaClient,
  integrationId: string,
  userId: string,
) {
  const access = await verifyIntegrationAccess(prisma, integrationId, userId, "manage");
  if ("error" in access) return access;

  await prisma.integration.delete({ where: { id: integrationId } });
  return { data: { deleted: true } };
}

export async function listIntegrations(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  opts: { includeArchived?: boolean } = {},
) {
  const member = await verifyWorkspaceMembership(prisma, workspaceId, userId);
  if (!member) return { error: "FORBIDDEN" as const, message: "Not a workspace member" };

  const integrations = await prisma.integration.findMany({
    where: {
      workspaceId,
      ...(opts.includeArchived ? {} : { archivedAt: null }),
    },
    include: { mappings: true },
    orderBy: { createdAt: "desc" },
  });

  // Strip credentials
  const safe = integrations.map(({ credentials: _creds, ...rest }) => rest);
  return { data: safe };
}

export async function testConnection(
  prisma: PrismaClient,
  integrationId: string,
  userId: string,
) {
  const access = await verifyIntegrationAccess(prisma, integrationId, userId, "manage");
  if ("error" in access) return access;

  const integration = await prisma.integration.findUnique({
    where: { id: integrationId },
  });
  if (!integration) return { error: "NOT_FOUND" as const, message: "Integration not found" };

  const adapter = getAdapter(integration.provider);
  if (!adapter) {
    return { error: "ADAPTER_NOT_FOUND" as const, message: `No adapter for provider: ${integration.provider}` };
  }

  const encKey = encryptionKey();
  if (!encKey) {
    return {
      error: "CONFIG_ERROR" as const,
      message: "ENCRYPTION_KEY not configured (it must be a 64-hex-character string)",
    };
  }

  try {
    const creds = decryptCredentials(
      integration.credentials as string,
      encKey,
    );
    const config = integration.config as Record<string, unknown>;

    if (integration.provider === "SLACK") {
      const token = creds["accessToken"];
      if (typeof token !== "string" || !token) {
        return {
          data: { connected: false, recordCount: 0, message: "Connection failed: missing Slack token" },
        };
      }
      const response = await fetch("https://slack.com/api/auth.test", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/x-www-form-urlencoded" },
        body: "",
        signal: AbortSignal.timeout(10_000),
      });
      const payload = (await response.json()) as { ok?: boolean; error?: string };
      if (!payload.ok) {
        return {
          data: {
            connected: false,
            recordCount: 0,
            message: `Connection failed: ${payload.error ?? "invalid Slack token"}`,
          },
        };
      }
      return { data: { connected: true, recordCount: 0, message: "Connection successful" } };
    }

    // Try fetching a small set of records
    const records = await adapter.fetchRecords(
      { ...config, perPage: 1, paginationLimit: 1 },
      creds,
    );

    return {
      data: {
        connected: true,
        recordCount: records.length,
        message: "Connection successful",
      },
    };
  } catch (err) {
    const message = networkFailure(err) ?? (err instanceof Error ? err.message : "Unknown error");
    return {
      data: {
        connected: false,
        recordCount: 0,
        message: `Connection failed: ${message}`,
      },
    };
  }
}

export async function syncIntegration(
  prisma: PrismaClient,
  integrationId: string,
  userId: string,
) {
  const access = await verifyIntegrationAccess(prisma, integrationId, userId, "manage");
  if ("error" in access) return access;

  const integration = await prisma.integration.findUnique({
    where: { id: integrationId },
  });
  if (!integration || !integration.isActive || integration.archivedAt) {
    return { error: "NOT_FOUND" as const, message: "Integration not found, paused, or archived" };
  }

  await integrationSyncQueue.add("sync", {
    integrationId,
    triggeredBy: userId,
  });

  return { data: { queued: true, message: "Sync job enqueued" } };
}

// ─── Mapping CRUD ──────────────────────────────────────────────

/**
 * Spec 078 T076 (review R3, F2): a mapping's `config` names the destination
 * row — config.baseTableId for targetEntity="base_table", config.routineId for
 * targetEntity="routine" — and the URL guard cannot see the body. The target
 * must live in the INTEGRATION's workspace, else NOT_FOUND (same shape a
 * missing id gets). An absent id is left to the apply step, which fails at
 * sync time with a clear "no config.baseTableId/routineId" reason (unchanged).
 */
async function assertMappingTargetInWorkspace(
  prisma: PrismaClient,
  workspaceId: string,
  targetEntity: string | undefined | null,
  config: Record<string, unknown> | null | undefined,
): Promise<boolean> {
  const cfg = (config ?? {}) as Record<string, unknown>;
  if (targetEntity === "base_table") {
    const tableId = cfg["baseTableId"];
    if (typeof tableId !== "string" || tableId.length === 0) return true;
    const table = await prisma.baseTable.findFirst({
      where: { id: tableId, workspaceId },
      select: { id: true },
    });
    return table !== null;
  }
  if (targetEntity === "routine") {
    const routineId = cfg["routineId"];
    if (typeof routineId !== "string" || routineId.length === 0) return true;
    const routine = await prisma.routine.findFirst({
      where: { id: routineId, workspaceId },
      select: { id: true },
    });
    return routine !== null;
  }
  return true;
}

/** Why this person may not point a mapping at its table, or null: a table of a space asks for the contributor role (spec 088). */
async function mappingTableRefusal(
  prisma: PrismaClient,
  userId: string,
  targetEntity: string | undefined | null,
  config: Record<string, unknown> | null | undefined,
) {
  const tableId = targetEntity === "base_table" ? config?.["baseTableId"] : undefined;
  if (typeof tableId !== "string") return null;
  const message = await spaceWriteRefusal(prisma, tableId, userId, { kind: "contribute" });
  return message === null ? null : { error: "FORBIDDEN" as const, message };
}

export async function listMappings(
  prisma: PrismaClient,
  integrationId: string,
  userId: string,
) {
  const access = await verifyIntegrationAccess(prisma, integrationId, userId, "read");
  if ("error" in access) return access;

  const mappings = await prisma.integrationMapping.findMany({
    where: { integrationId },
    orderBy: { createdAt: "asc" },
  });
  return { data: mappings };
}

export async function createMapping(
  prisma: PrismaClient,
  integrationId: string,
  userId: string,
  data: {
    direction: string;
    sourceEntity: string;
    targetEntity: string;
    fieldMap: Record<string, string>;
    filterConditions?: unknown;
    transformRules?: unknown;
    /** Provider/destination-specific extras. For targetEntity="base_table": { baseTableId } */
    config?: Record<string, unknown>;
  },
) {
  const access = await verifyIntegrationAccess(prisma, integrationId, userId, "manage");
  if ("error" in access) return access;

  // Review R3 F2 — the destination table/routine must be the integration's
  // own workspace's; a foreign id is refused before anything is written.
  if (
    !(await assertMappingTargetInWorkspace(
      prisma,
      access.integration.workspaceId,
      data.targetEntity,
      data.config ?? null,
    ))
  ) {
    return { error: "NOT_FOUND" as const, message: "Not found" };
  }
  const refusal = await mappingTableRefusal(prisma, userId, data.targetEntity, data.config);
  if (refusal) return refusal;

  const mapping = await prisma.integrationMapping.create({
    data: {
      integrationId,
      direction: data.direction as Prisma.EnumMapDirectionFieldUpdateOperationsInput["set"] & string,
      sourceEntity: data.sourceEntity,
      targetEntity: data.targetEntity,
      fieldMap: data.fieldMap as Prisma.InputJsonValue,
      filterConditions: (data.filterConditions ?? null) as Prisma.InputJsonValue,
      transformRules: (data.transformRules ?? null) as Prisma.InputJsonValue,
      config: (data.config ?? null) as Prisma.InputJsonValue,
      isActive: true,
    },
  });

  return { data: mapping };
}

export async function updateMapping(
  prisma: PrismaClient,
  integrationId: string,
  mappingId: string,
  userId: string,
  data: {
    direction?: string;
    sourceEntity?: string;
    targetEntity?: string;
    fieldMap?: Record<string, string>;
    filterConditions?: unknown;
    transformRules?: unknown;
    config?: Record<string, unknown> | null;
    isActive?: boolean;
  },
) {
  const access = await verifyIntegrationAccess(prisma, integrationId, userId, "manage");
  if ("error" in access) return access;

  const existing = await prisma.integrationMapping.findFirst({
    where: { id: mappingId, integrationId },
  });
  if (!existing) return { error: "NOT_FOUND" as const, message: "Mapping not found" };

  // Review R3 F2 — validate the EFFECTIVE target (patched value or the stored
  // one) whenever the patch touches targetEntity or config, so a stored-before-
  // the-fix foreign target can neither be re-affirmed nor switched in.
  if (data.targetEntity !== undefined || data.config !== undefined) {
    const effectiveTargetEntity = data.targetEntity ?? existing.targetEntity;
    const effectiveConfig =
      data.config !== undefined ? data.config : (existing.config as Record<string, unknown> | null);
    if (
      !(await assertMappingTargetInWorkspace(
        prisma,
        access.integration.workspaceId,
        effectiveTargetEntity,
        effectiveConfig,
      ))
    ) {
      return { error: "NOT_FOUND" as const, message: "Not found" };
    }
    const refusal = await mappingTableRefusal(prisma, userId, effectiveTargetEntity, effectiveConfig);
    if (refusal) return refusal;
  }

  const updateData: Record<string, unknown> = {};
  if (data.direction !== undefined) updateData["direction"] = data.direction;
  if (data.sourceEntity !== undefined) updateData["sourceEntity"] = data.sourceEntity;
  if (data.targetEntity !== undefined) updateData["targetEntity"] = data.targetEntity;
  if (data.fieldMap !== undefined) updateData["fieldMap"] = data.fieldMap;
  if (data.filterConditions !== undefined)
    updateData["filterConditions"] = data.filterConditions;
  if (data.transformRules !== undefined)
    updateData["transformRules"] = data.transformRules;
  if (data.config !== undefined) updateData["config"] = data.config;
  if (data.isActive !== undefined) updateData["isActive"] = data.isActive;

  const mapping = await prisma.integrationMapping.update({
    where: { id: mappingId },
    data: updateData as Prisma.IntegrationMappingUpdateInput,
  });

  return { data: mapping };
}

export async function deleteMapping(
  prisma: PrismaClient,
  integrationId: string,
  mappingId: string,
  userId: string,
) {
  const access = await verifyIntegrationAccess(prisma, integrationId, userId, "manage");
  if ("error" in access) return access;

  const existing = await prisma.integrationMapping.findFirst({
    where: { id: mappingId, integrationId },
  });
  if (!existing) return { error: "NOT_FOUND" as const, message: "Mapping not found" };

  await prisma.integrationMapping.delete({ where: { id: mappingId } });
  return { data: { deleted: true } };
}

// ─── Sync Logs ──────────────────────────────────────────────────

export async function getSyncLogs(
  prisma: PrismaClient,
  integrationId: string,
  userId: string,
  limit = 50,
) {
  const access = await verifyIntegrationAccess(prisma, integrationId, userId, "read");
  if ("error" in access) return access;

  const logs = await prisma.integrationSyncLog.findMany({
    where: { integrationId },
    orderBy: { startedAt: "desc" },
    take: limit,
  });

  return { data: logs };
}

// ─── Webhook Endpoints ─────────────────────────────────────────

export async function createWebhookEndpoint(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  data: {
    name: string;
    events: string[];
    url?: string;
    isInbound?: boolean;
  },
) {
  const member = await verifyWorkspaceMembership(prisma, workspaceId, userId);
  if (!member) return { error: "FORBIDDEN" as const, message: "Not a workspace member" };
  if (member.role === "GUEST")
    return { error: "FORBIDDEN" as const, message: "Insufficient permissions" };

  // Spec 078 R25/T165 — creating an OUTBOUND endpoint is create-time gated on
  // the outboundWebhooks plan capability (same gate as the assistant-issued
  // webhook-subscription service). Inbound endpoints are never gated.
  if ((data.isInbound ?? true) === false) {
    const capGate = await assertCapability(prisma, { workspaceId }, "outboundWebhooks", {
      actorUserId: userId,
    });
    if (!capGate.ok) return capGate.error;
  }

  // Spec 078 T218 — an OUTBOUND endpoint's URL is contacted by our server, so
  // judge it at save time. Inbound endpoints are only ever called BY others,
  // so their URL is not checked here.
  if ((data.isInbound ?? true) === false && data.url) {
    const check = checkOutboundUrl(data.url);
    if (!check.ok) return { error: "VALIDATION_ERROR" as const, message: check.message };
  }

  // Generate a random secret for HMAC verification
  const { randomBytes } = await import("node:crypto");
  const secret = randomBytes(32).toString("hex");

  // Spec 078 — inbound endpoints are created requiring a signature, with the
  // secret also stored AES-256-GCM-encrypted (secretEnc, the authoritative
  // copy). The plain `secret` column keeps being written for this release:
  // outbound signing and the creator response still read it (see the 078
  // reader inventory). Creation requires the platform key, same as
  // createIntegration above.
  const encKey = encryptionKey();
  if (!encKey) {
    return {
      error: "CONFIG_ERROR" as const,
      message: "ENCRYPTION_KEY not configured (it must be a 64-hex-character string)",
    };
  }

  const endpoint = await prisma.webhookEndpoint.create({
    data: {
      workspaceId,
      createdById: userId,
      name: data.name,
      secret,
      secretEnc: encryptString(secret, encKey),
      url: data.url ?? null,
      events: data.events,
      isInbound: data.isInbound ?? true,
      isActive: true,
      requireSignature: true,
    },
  });

  return { data: stripSecretEnc(endpoint) };
}

export async function updateWebhookEndpoint(
  prisma: PrismaClient,
  endpointId: string,
  userId: string,
  data: {
    name?: string;
    url?: string;
    events?: string[];
    isActive?: boolean;
  },
) {
  const endpoint = await prisma.webhookEndpoint.findUnique({
    where: { id: endpointId },
  });
  if (!endpoint) return { error: "NOT_FOUND" as const, message: "Webhook endpoint not found" };

  const member = await verifyWorkspaceMembership(
    prisma,
    endpoint.workspaceId,
    userId,
  );
  // A caller who is not an active member gets the same answer as for an id
  // that does not exist.
  if (!member) return { error: "NOT_FOUND" as const, message: "Webhook endpoint not found" };
  // Changing an endpoint needs what creating one needs.
  if (!(await hasCapability(prisma, userId, endpoint.workspaceId, "manage_integrations"))) return NEEDS_MANAGE_INTEGRATIONS;
  // The route hands over the request body as it came, so each field is
  // checked for its type here; a missing body changes nothing.
  const input = (data ?? {}) as Record<string, unknown>;
  const invalid = (message: string) => ({ error: "VALIDATION_ERROR" as const, message });
  const updateData: Record<string, unknown> = {};

  if (input["name"] !== undefined) {
    if (typeof input["name"] !== "string" || input["name"].trim() === "") return invalid("name must be a non-empty string");
    updateData["name"] = input["name"];
  }
  if (input["url"] !== undefined) {
    const url = input["url"];
    if (typeof url !== "string") return invalid("url must be a string");
    if (url === "") {
      // An outbound endpoint without an address cannot deliver anything.
      if (!endpoint.isInbound) return invalid("url is required for an outbound endpoint");
    } else {
      // Spec 078 T218 — the new URL is judged at save time, like on create.
      const check = checkOutboundUrl(url);
      if (!check.ok) return invalid(check.message);
    }
    // The address it has is not written again: somebody else may be changing it at this moment, and that would undo it unasked.
    if (url !== endpoint.url) {
      updateData["url"] = url;
      // What goes to an address is what the person who set it can open (spec 086, R17).
      updateData["createdById"] = userId;
    }
  }
  if (input["events"] !== undefined) {
    const events = input["events"];
    if (!Array.isArray(events) || events.some((e) => typeof e !== "string")) return invalid("events must be a list of strings");
    updateData["events"] = events;
  }
  if (input["isActive"] !== undefined) {
    if (typeof input["isActive"] !== "boolean") return invalid("isActive must be true or false");
    updateData["isActive"] = input["isActive"];
    // Switching an endpoint on also clears the automatic disable set after
    // repeated delivery failures; nothing else ever clears it.
    if (input["isActive"]) {
      updateData["disabledAt"] = null;
      updateData["failureCount"] = 0;
    }
  }

  const write = (db: Prisma.TransactionClient) =>
    db.webhookEndpoint.update({ where: { id: endpointId }, data: updateData as Prisma.WebhookEndpointUpdateInput });
  if (updateData["url"] === undefined) return { data: stripSecretEnc(await write(prisma)) };

  const { written, waitingWorkflows } = await changeAddress(prisma, { workspaceId: endpoint.workspaceId, endpointId, changerId: userId }, write);
  return { data: { ...stripSecretEnc(written), waitingWorkflows } };
}

export async function deleteWebhookEndpoint(
  prisma: PrismaClient,
  endpointId: string,
  userId: string,
) {
  const endpoint = await prisma.webhookEndpoint.findUnique({
    where: { id: endpointId },
  });
  if (!endpoint) return { error: "NOT_FOUND" as const, message: "Webhook endpoint not found" };

  const member = await verifyWorkspaceMembership(
    prisma,
    endpoint.workspaceId,
    userId,
  );
  if (!member) return { error: "NOT_FOUND" as const, message: "Webhook endpoint not found" };
  if (!(await hasCapability(prisma, userId, endpoint.workspaceId, "manage_integrations"))) return NEEDS_MANAGE_INTEGRATIONS;

  await prisma.webhookEndpoint.delete({ where: { id: endpointId } });
  return { data: { deleted: true } };
}

export async function listWebhookEndpoints(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
) {
  const member = await verifyWorkspaceMembership(prisma, workspaceId, userId);
  if (!member) return { error: "FORBIDDEN" as const, message: "Not a workspace member" };

  // The plain signing secret lets its holder forge signed inbound requests, so
  // it goes only to the people who may edit endpoints. Everyone else (a plain
  // Member, a Guest) gets secret: null and secretHidden: true.
  const mayReadSecret = await hasCapability(prisma, userId, workspaceId, "manage_integrations");

  const endpoints = await prisma.webhookEndpoint.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "desc" },
  });

  // meta carries the announced signature cut-over date so the web panel can
  // warn about unsigned endpoints (spec 078 follow-up).
  return {
    data: endpoints.map((row) => {
      const endpoint = stripSecretEnc(row);
      return mayReadSecret
        ? { ...endpoint, secretHidden: false }
        : { ...endpoint, secret: null, secretHidden: true };
    }),
    meta: { signatureCutoverDate: readSignatureCutoverDate() },
  };
}

export async function getWebhookDeliveries(
  prisma: PrismaClient,
  endpointId: string,
  userId: string,
  limit = 50,
): Promise<{ data: VisibleDelivery[] } | { error: "NOT_FOUND" | "FORBIDDEN"; message: string }> {
  const endpoint = await prisma.webhookEndpoint.findUnique({
    where: { id: endpointId },
  });
  if (!endpoint) return { error: "NOT_FOUND" as const, message: "Webhook endpoint not found" };

  const member = await verifyWorkspaceMembership(
    prisma,
    endpoint.workspaceId,
    userId,
  );
  if (!member) return { error: "NOT_FOUND" as const, message: "Webhook endpoint not found" };
  // Deliveries hold the event payloads sent and the bodies the target
  // answered with. Spec 078 T225 — the same INTEGRATION VIEW permission the
  // endpoint list requires (requirePermission("INTEGRATION", "VIEW") on the
  // list route; checkPermission here, where the endpoint names the
  // workspace). Guests hold NONE, so the old explicit guest refusal is
  // subsumed.
  const canView = await checkPermission(prisma, userId, endpoint.workspaceId, "INTEGRATION", "VIEW");
  if (!canView) {
    return { error: "FORBIDDEN" as const, message: "Insufficient permissions" };
  }

  const take = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 200) : 50;
  const deliveries = await prisma.webhookDelivery.findMany({
    where: { endpointId },
    orderBy: { createdAt: "desc" },
    take,
  });

  // What others sent to an inbound address is no content of a project.
  if (endpoint.isInbound) return { data: deliveries };
  return { data: await visibleDeliveries(prisma, { userId, workspaceId: endpoint.workspaceId }, deliveries) };
}
