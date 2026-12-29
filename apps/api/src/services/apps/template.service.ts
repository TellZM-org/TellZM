// AppTemplate service (feature 056-app-builder, US3).
//
// Loads blueprints from JSON files on disk, seeds them as `AppTemplate` rows
// at startup (idempotent upsert by `key`), lists them for the gallery, and
// installs them into a workspace.
//
// Install runs primitives first (using existing primitive-creation services
// so each one gets its proper backing infrastructure — e.g. Form's BaseTable),
// then wraps the App + AppComponent + AppWire writes in a single Prisma
// `$transaction`. If those writes fail, the primitives are orphaned but
// soft-deletable; this trade-off keeps the install service simple and avoids
// having to rewrite primitive-creation flows to live inside a single tx.

import type {
  MemberRole,
  Prisma,
  PrismaClient,
} from "@prisma/client";
import marketingCampaignsJson from "./templates/marketing-campaigns.json" with { type: "json" };
import promotionsJson from "./templates/promotions.json" with { type: "json" };
import contentEngineJson from "./templates/content-engine.json" with { type: "json" };
import type {
  App,
  AppComponentKind,
  AppTemplate,
  AppTemplateBlueprint,
  AppTemplateSummary,
  AppTemplateWire,
  TriggerType,
  ActionType,
} from "@axon/shared-types";
import { canInstallAppTemplate } from "./permissions.js";
import { emitAppEvent } from "./socket-emit.js";
import type { SocketService } from "../../lib/socket-service.js";
import { createForm } from "../form.service.js";
import { isServiceError } from "../../lib/service-result.js";
import { assertCanCreate } from "../../edition/entitlements.js";
import { createProjectWithOwner } from "../project-create.js";
import { publishProjectsCreated } from "../project-events.js";

export type CallerCtx = { userId: string; role: MemberRole };

export type TemplateError =
  | { code: "NOT_FOUND"; message: string }
  | { code: "FORBIDDEN"; message: string }
  | { code: "TEMPLATE_INCOMPATIBLE"; message: string }
  | { code: "VALIDATION_ERROR"; message: string }
  | { code: "PLAN_LIMIT_EXCEEDED"; message: string; details?: unknown };

export type TemplateResult<T> = { ok: true; data: T } | { ok: false; error: TemplateError };

// ---------------------------------------------------------------------------
// Static blueprints (compile-time imported JSON; works in dev + prod)
// ---------------------------------------------------------------------------

type DiskBlueprint = AppTemplateBlueprint & { key: string; version: number };

const BUNDLED_BLUEPRINTS: readonly DiskBlueprint[] = [
  marketingCampaignsJson as unknown as DiskBlueprint,
  promotionsJson as unknown as DiskBlueprint,
  contentEngineJson as unknown as DiskBlueprint,
];

export function loadBlueprints(): readonly DiskBlueprint[] {
  for (const bp of BUNDLED_BLUEPRINTS) {
    if (!bp.key || !bp.name || !bp.components || !bp.wires) {
      throw new Error(`Malformed blueprint ${bp.key ?? "(unnamed)"}: missing required fields`);
    }
  }
  return BUNDLED_BLUEPRINTS;
}

// ---------------------------------------------------------------------------
// Seed (boot-time idempotent)
// ---------------------------------------------------------------------------

/**
 * Reads JSON blueprints from disk and upserts them as AppTemplate rows. Safe
 * to call on every boot — re-running with no changes is a no-op.
 */
export async function seedTemplates(prisma: PrismaClient): Promise<{
  seeded: number;
  updated: number;
  unchanged: number;
}> {
  const blueprints = loadBlueprints();
  let seeded = 0;
  let updated = 0;
  let unchanged = 0;
  for (const bp of blueprints) {
    const existing = await prisma.appTemplate.findUnique({ where: { key: bp.key } });
    const blueprintJson = bp as unknown as Prisma.InputJsonValue;
    if (!existing) {
      await prisma.appTemplate.create({
        data: {
          key: bp.key,
          name: bp.name,
          description: bp.description,
          iconUrl: null,
          version: bp.version ?? 1,
          blueprint: blueprintJson,
          isPublished: true,
        },
      });
      seeded++;
    } else if (existing.version !== bp.version) {
      await prisma.appTemplate.update({
        where: { key: bp.key },
        data: {
          name: bp.name,
          description: bp.description,
          version: bp.version ?? 1,
          blueprint: blueprintJson,
        },
      });
      updated++;
    } else {
      unchanged++;
    }
  }
  return { seeded, updated, unchanged };
}

// ---------------------------------------------------------------------------
// List + get
// ---------------------------------------------------------------------------

function summarise(row: {
  id: string;
  key: string;
  name: string;
  description: string;
  iconUrl: string | null;
  version: number;
  blueprint: Prisma.JsonValue;
  isPublished: boolean;
  createdAt: Date;
  updatedAt: Date;
}): AppTemplateSummary {
  const bp = row.blueprint as unknown as AppTemplateBlueprint;
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    description: row.description,
    iconUrl: row.iconUrl,
    version: row.version,
    isPublished: row.isPublished,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    previewComponentCount: bp.components.length,
    previewWires: bp.wires.map((w) => ({
      summary: `${w.sourceEvent} → ${w.targetAction}`,
    })),
  };
}

export async function listTemplates(prisma: PrismaClient): Promise<AppTemplateSummary[]> {
  const rows = await prisma.appTemplate.findMany({
    where: { isPublished: true },
    orderBy: { name: "asc" },
  });
  return rows.map(summarise);
}

export async function getTemplate(
  prisma: PrismaClient,
  templateId: string,
): Promise<TemplateResult<AppTemplate>> {
  const row = await prisma.appTemplate.findUnique({ where: { id: templateId } });
  if (!row) return { ok: false, error: { code: "NOT_FOUND", message: "Template not found" } };
  return {
    ok: true,
    data: {
      id: row.id,
      key: row.key,
      name: row.name,
      description: row.description,
      iconUrl: row.iconUrl,
      version: row.version,
      blueprint: row.blueprint as unknown as AppTemplateBlueprint,
      isPublished: row.isPublished,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    },
  };
}

// ---------------------------------------------------------------------------
// Install
// ---------------------------------------------------------------------------

export type InstallResult = {
  app: App;
  componentCount: number;
  wireCount: number;
  primitivesCreated: Array<{ kind: AppComponentKind; id: string }>;
};

type ComponentJson = {
  ref: string;
  kind: AppComponentKind;
  label: string;
  spec: Record<string, unknown>;
  config?: Record<string, unknown>;
};

/**
 * Installs a template into a workspace. OWNER/ADMIN only.
 *
 * Order of operations:
 *  1. Validate caller + template.
 *  2. Create primitives (Form / Project / SubCalendar) one at a time.
 *  3. In a single $transaction: create App, AppComponents, AppWires, set
 *     primaryActionComponentId, set pinnedSortOrder.
 *  4. Emit `app:created`.
 */
export async function installTemplate(
  prisma: PrismaClient,
  socketService: SocketService | null,
  workspaceId: string,
  templateId: string,
  caller: CallerCtx,
  overrides: { name?: string; color?: string } = {},
): Promise<TemplateResult<InstallResult>> {
  if (!canInstallAppTemplate(caller)) {
    return {
      ok: false,
      error: { code: "FORBIDDEN", message: "Only workspace OWNER/ADMIN can install templates" },
    };
  }

  const tplRes = await getTemplate(prisma, templateId);
  if (!tplRes.ok) return tplRes;
  const tpl = tplRes.data;
  if (!tpl.isPublished) {
    return { ok: false, error: { code: "FORBIDDEN", message: "Template is not published" } };
  }

  const bp = tpl.blueprint;
  const components = bp.components as unknown as ComponentJson[];

  // Pre-flight: ensure every component is a kind we can install.
  const supported: AppComponentKind[] = ["FORM", "PROJECT", "SUB_CALENDAR"];
  for (const c of components) {
    if (!supported.includes(c.kind)) {
      return {
        ok: false,
        error: {
          code: "TEMPLATE_INCOMPATIBLE",
          message: `Component kind ${c.kind} is not supported by the v1 installer`,
        },
      };
    }
  }

  // Pre-flight: plan limit check for projects created by this template
  const projectCount = components.filter((c) => c.kind === "PROJECT").length;
  if (projectCount > 0) {
    const gate = await assertCanCreate(prisma, { workspaceId }, "project", {
      adding: projectCount,
      actorUserId: caller.userId,
    });
    if (!gate.ok) {
      return {
        ok: false,
        error: {
          code: "PLAN_LIMIT_EXCEEDED",
          message: gate.error.message,
          details: gate.error.details,
        },
      };
    }
  }

  // ── Step 1: create primitives outside the App tx ──────────────────────
  // We can't easily put createForm() inside one $transaction because it spawns
  // multiple inter-dependent writes (BaseTable + BaseField + Form). The cost
  // of failure in the App-tx step below is one orphaned primitive — soft
  // deletable from the workspace.
  const refToPrimitive = new Map<string, { kind: AppComponentKind; id: string; createdByApp: true }>();
  const created: InstallResult["primitivesCreated"] = [];

  for (const c of components) {
    if (c.kind === "FORM") {
      const spec = c.spec as { name: string; description?: string; fields: unknown[] };
      const result = await createForm(prisma, workspaceId, caller.userId, {
        name: spec.name,
        description: spec.description,
        fields: spec.fields as never,
      });
      if (isServiceError(result)) {
        return {
          ok: false,
          error: { code: "VALIDATION_ERROR", message: `Form ${c.ref}: ${result.message}` },
        };
      }
      refToPrimitive.set(c.ref, { kind: "FORM", id: result.data.formId, createdByApp: true });
      created.push({ kind: "FORM", id: result.data.formId });
    } else if (c.kind === "PROJECT") {
      const spec = c.spec as { name: string; description?: string; color?: string };
      const slug = await generateProjectSlug(prisma, spec.name);
      const proj = await createProjectWithOwner(prisma, caller.userId, {
        workspaceId,
        name: spec.name,
        slug,
        description: spec.description,
        color: spec.color ?? bp.color,
        defaultView: "BOARD",
      });
      refToPrimitive.set(c.ref, { kind: "PROJECT", id: proj.id, createdByApp: true });
      created.push({ kind: "PROJECT", id: proj.id });
    } else if (c.kind === "SUB_CALENDAR") {
      const spec = c.spec as { name: string; description?: string; color: string };
      const sub = await prisma.subCalendar.create({
        data: {
          workspaceId,
          name: spec.name,
          description: spec.description ?? null,
          color: spec.color,
          createdById: caller.userId,
          scope: "WORKSPACE",
        },
      });
      refToPrimitive.set(c.ref, { kind: "SUB_CALENDAR", id: sub.id, createdByApp: true });
      created.push({ kind: "SUB_CALENDAR", id: sub.id });
    }
  }

  // ── Step 2: create App + AppComponents + AppWires in one tx ──────────
  const appName = (overrides.name ?? bp.name).trim();
  const appColor = overrides.color ?? bp.color;
  const appSlug = await generateUniqueAppSlug(prisma, workspaceId, appName);

  const result = await prisma.$transaction(async (tx) => {
    const app = await tx.app.create({
      data: {
        workspaceId,
        slug: appSlug,
        name: appName,
        description: bp.description,
        icon: bp.icon ?? null,
        color: appColor,
        createdById: caller.userId,
        editScope: bp.editScope ?? "CREATOR_AND_ADMINS",
        useScope: bp.useScope ?? "MEMBERS",
        templateId: tpl.id,
        pinnedSortOrder: 0,
        designVersion: 1,
      },
    });

    // Components (in blueprint order)
    const refToComponentId = new Map<string, string>();
    for (let i = 0; i < components.length; i++) {
      const c = components[i]!;
      const prim = refToPrimitive.get(c.ref);
      if (!prim) continue;
      const row = await tx.appComponent.create({
        data: {
          appId: app.id,
          kind: c.kind,
          primitiveId: prim.id,
          label: c.label,
          config: (c.config ?? {}) as Prisma.InputJsonValue,
          sortOrder: i,
          createdByApp: true,
        },
      });
      refToComponentId.set(c.ref, row.id);
    }

    // Wires
    const wires = bp.wires as AppTemplateWire[];
    let wireCount = 0;
    for (const w of wires) {
      const sourceId = w.sourceComponentRef ? refToComponentId.get(w.sourceComponentRef) ?? null : null;
      const targetId = w.targetComponentRef ? refToComponentId.get(w.targetComponentRef) ?? null : null;
      const actionConfig: Record<string, unknown> = { ...(w.actionConfig ?? {}) };
      if (w.targetAction === "calendar.create_event" && !actionConfig["subCalendarId"] && w.targetComponentRef) {
        const prim = refToPrimitive.get(w.targetComponentRef);
        if (prim?.kind === "SUB_CALENDAR") actionConfig["subCalendarId"] = prim.id;
      }
      await tx.appWire.create({
        data: {
          appId: app.id,
          sourceComponentId: sourceId,
          sourceEvent: w.sourceEvent as TriggerType,
          condition: (w.condition ?? null) as Prisma.InputJsonValue,
          targetComponentId: targetId,
          targetAction: w.targetAction as ActionType,
          actionConfig: actionConfig as Prisma.InputJsonValue,
          enabled: true,
          isPrimaryActionWire: w.isPrimaryActionWire ?? false,
          populatesInstancePointer: w.populatesInstancePointer ?? false,
          instancePointerField: w.instancePointerField ?? null,
          savedById: caller.userId,
        },
      });
      wireCount++;
    }

    // Primary action
    const primaryRef = bp.primaryActionComponentRef;
    const primaryComponentId = primaryRef ? refToComponentId.get(primaryRef) ?? null : null;
    // Capture the updated row — the `app` from create() still has a null
    // primaryActionComponentId, and it is what the caller receives via
    // `data.app` below. Returning the stale snapshot made installTemplate
    // report primaryActionComponentId: null even though the DB row was set.
    let finalApp = app;
    if (primaryComponentId) {
      finalApp = await tx.app.update({
        where: { id: app.id },
        data: { primaryActionComponentId: primaryComponentId },
      });
    }

    return { app: finalApp, wireCount, refToComponentId };
  });

  // ── Step 3: emit socket + return ─────────────────────────────────────
  await publishProjectsCreated(
    prisma,
    workspaceId,
    created.flatMap((entry) => (entry.kind === "PROJECT" ? [entry.id] : [])),
  );
  emitAppEvent(socketService, "app:created", { workspaceId, app: { id: result.app.id } });

  return {
    ok: true,
    data: {
      app: rowToApp(result.app),
      componentCount: components.length,
      wireCount: result.wireCount,
      primitivesCreated: created,
    },
  };
}

// ---------------------------------------------------------------------------
// Helpers (slug + row mapping)
// ---------------------------------------------------------------------------

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

async function generateUniqueAppSlug(
  prisma: PrismaClient,
  workspaceId: string,
  name: string,
): Promise<string> {
  const base = slugify(name) || "app";
  let candidate = base;
  let n = 2;
  while (true) {
    const existing = await prisma.app.findFirst({
      where: { workspaceId, slug: candidate },
      select: { id: true },
    });
    if (!existing) return candidate;
    candidate = `${base}-${n++}`;
    if (n > 1000) throw new Error("Could not generate unique app slug");
  }
}

async function generateProjectSlug(prisma: PrismaClient, name: string): Promise<string> {
  const base = slugify(name) || "project";
  let candidate = base;
  let n = 2;
  while (true) {
    const existing = await prisma.project.findFirst({
      where: { slug: candidate },
      select: { id: true },
    });
    if (!existing) return candidate;
    candidate = `${base}-${n++}`;
    if (n > 1000) throw new Error("Could not generate unique project slug");
  }
}

function rowToApp(row: {
  id: string;
  workspaceId: string;
  slug: string;
  name: string;
  description: string | null;
  icon: string | null;
  color: string;
  createdById: string;
  editScope: string;
  useScope: string;
  primaryActionComponentId: string | null;
  designVersion: number;
  templateId: string | null;
  pinnedSortOrder: number;
  deletedAt: Date | null;
  deletedById: string | null;
  createdAt: Date;
  updatedAt: Date;
}): App {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    slug: row.slug,
    name: row.name,
    description: row.description,
    icon: row.icon,
    color: row.color,
    createdById: row.createdById,
    editScope: row.editScope as App["editScope"],
    useScope: row.useScope as App["useScope"],
    primaryActionComponentId: row.primaryActionComponentId,
    designVersion: row.designVersion,
    templateId: row.templateId,
    pinnedSortOrder: row.pinnedSortOrder,
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
    deletedById: row.deletedById,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
