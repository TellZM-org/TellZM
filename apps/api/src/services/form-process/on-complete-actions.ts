/**
 * Executes on_complete actions declared on a FormProcessTemplate's terminal node.
 *
 * Currently supports:
 *   - clone_project_process: instantiate a project-process (legacy ProcessTemplate)
 *     with field mappings from the form-process instance's master record.
 *
 * The action shape mirrors Forms v2's AutomationAction so authors familiar with
 * form automations can compose process chains with the same vocabulary.
 */
import { Prisma } from "@prisma/client";
import type { PrismaClient } from "@prisma/client";
import { assertCanCreate } from "../../edition/entitlements.js";
import { insertTaskRow } from "../task.service.js";
import { publishTaskChanges, type TaskChange } from "../task-events.js";
import { createProjectWithOwner } from "../project-create.js";
import { publishProjectsCreated } from "../project-events.js";

export type OnCompleteAction = { type: string; config: Record<string, unknown> };

export type ActionExecutionResult = {
  type: string;
  status: "ok" | "skipped" | "error";
  /** Always present on success. The shape varies by action — clone_project_process
   *  returns { spawnedProjectId, spawnedProjectName, spawnedProjectSlug }. */
  data?: Record<string, unknown>;
  error?: string;
};

/**
 * Run every on_complete action attached to a terminal node. Errors are caught
 * per-action so one misconfigured action doesn't poison the whole instance —
 * each failure is recorded in the returned results array, the engine writes
 * them to transitionLog for audit.
 */
export async function executeOnCompleteActions(
  prisma: PrismaClient,
  ctx: {
    actions: OnCompleteAction[];
    instanceId: string;
    workspaceId: string;
    userId: string;
    /** Master record values keyed by form field key (e.g. activity_name). */
    masterValues: Record<string, unknown>;
    /** Triggering user — used as the actor for the spawned project's mutations. */
  },
): Promise<ActionExecutionResult[]> {
  const out: ActionExecutionResult[] = [];
  const masterResolver = await buildMasterResolver(prisma, ctx.instanceId, ctx.masterValues);
  const execCtx = { ...ctx, masterResolver };
  for (const action of ctx.actions) {
    try {
      const data = await executeOne(prisma, action, execCtx);
      out.push({ type: action.type, status: data ? "ok" : "skipped", data: data ?? undefined });
    } catch (err) {
      out.push({
        type: action.type,
        status: "error",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return out;
}

async function executeOne(
  prisma: PrismaClient,
  action: OnCompleteAction,
  ctx: {
    instanceId: string;
    workspaceId: string;
    userId: string;
    masterValues: Record<string, unknown>;
    masterResolver: MasterResolver;
  },
): Promise<Record<string, unknown> | null> {
  if (action.type === "clone_project_process") {
    return cloneProjectProcess(prisma, action.config, ctx);
  }
  // Unknown action: signal explicitly so the engine logs it. Forms v2 automations
  // are evaluated separately on form submission — they don't run here.
  throw new Error(`Unsupported on_complete action type '${action.type}'`);
}

// ─── clone_project_process ──────────────────────────────────

/**
 * Resolve a mapping spec against the master record. Three forms are supported:
 *   1. `"$master.<field_key>"` (whole string)        → literal field value
 *      `{ "name": "$master.activity_name" }`
 *   2. `"{{master.<field_key>}}"` placeholders inside any string, mixed with
 *      free text, multiple times. The result is a string formula.
 *      `{ "name": "{{master.activity}} — {{master.project_name}}" }`
 *   3. Anything else                                  → returned verbatim
 *
 * Use form #2 when authors want to combine multiple fields into one column
 * (e.g. project name = "<activity> — <project_name>"). Missing fields render
 * as empty so a typo in a field key never explodes the action — but it does
 * leave a visible gap, which is a useful authoring signal.
 */
type MasterResolver = {
  resolveKey: (key: string) => unknown;
};

function resolveValueRef(spec: unknown, master: MasterResolver): unknown {
  if (typeof spec !== "string") return spec;
  // Form #1 — whole-string `$master.x` returns the underlying value as-is
  // (preserves number/boolean types instead of forcing toString).
  if (spec.startsWith("$master.") && !spec.includes("{{")) {
    const key = spec.slice("$master.".length);
    return master.resolveKey(key);
  }
  // Form #2 — interpolate `{{master.x}}` placeholders. Result is always a string.
  if (spec.includes("{{")) {
    return spec.replace(/\{\{\s*master\.([\w.]+)\s*\}\}/g, (_match, key: string) => {
      const path = key.split(".");
      let cur: unknown = master.resolveKey(path[0] ?? "");
      for (const p of path.slice(1)) {
        if (cur === null || cur === undefined) return "";
        cur = (cur as Record<string, unknown>)[p];
      }
      if (cur === null || cur === undefined) return "";
      if (typeof cur === "object") return JSON.stringify(cur);
      return String(cur);
    });
  }
  return spec;
}

async function buildMasterResolver(
  prisma: PrismaClient,
  instanceId: string,
  masterValues: Record<string, unknown>,
): Promise<MasterResolver> {
  const inst = await prisma.formProcessInstance.findUnique({
    where: { id: instanceId },
    select: {
      template: {
        select: {
          masterTable: {
            select: {
              primaryFieldId: true,
              fields: {
                where: { deletedAt: null },
                select: { id: true, name: true, type: true, position: true, isPrimary: true },
                orderBy: { position: "asc" },
              },
            },
          },
        },
      },
    },
  });
  const table = inst?.template?.masterTable;
  const fields = table?.fields ?? [];
  const primaryFieldId = table?.primaryFieldId ?? null;
  const nameFieldId =
    primaryFieldId ??
    fields.find((f) => f.isPrimary)?.id ??
    fields.find((f) => f.type === "text" || f.type === "long_text")?.id ??
    fields[0]?.id ??
    null;
  // The master record holds the trigger form's values as typed (keyed by the form's field keys,
  // engine.service.ts) and, for a rendered name, the primary field's id. So a table field is found
  // by its id, or by its name lower-cased or written as a key ("Plant" → "plant", "Due date" → "due_date").
  const has = (k: string) => Object.prototype.hasOwnProperty.call(masterValues, k);
  const keyOf = (name: string) => name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  const valueOfField = (f: { id: string; name: string } | undefined): unknown => {
    if (!f) return undefined;
    for (const k of [f.id, f.name.trim().toLowerCase(), keyOf(f.name)]) if (k && has(k)) return masterValues[k];
    return undefined;
  };
  const byFieldName = new Map(fields.map((f) => [f.name.trim().toLowerCase(), f]));
  return {
    resolveKey: (key: string) => {
      if (has(key)) return masterValues[key];
      const byName = valueOfField(byFieldName.get(key.trim().toLowerCase()));
      if (byName !== undefined) return byName;
      if (key === "name") return valueOfField(fields.find((f) => f.id === nameFieldId));
      return undefined;
    },
  };
}

/**
 * Project field paths supported in field_mappings. Top-level scalar columns plus
 * dotted "metadata.<anything>" — anything else is rejected loud so a typo
 * doesn't silently drop a field.
 */
const PROJECT_SCALAR_FIELDS = new Set(["name", "description", "color", "icon"]);

async function cloneProjectProcess(
  prisma: PrismaClient,
  config: Record<string, unknown>,
  ctx: {
    instanceId: string;
    workspaceId: string;
    userId: string;
    masterValues: Record<string, unknown>;
    masterResolver: MasterResolver;
  },
): Promise<Record<string, unknown>> {
  const processTemplateId = config["process_template_id"];
  const fieldMappings = (config["field_mappings"] ?? {}) as Record<string, unknown>;
  if (typeof processTemplateId !== "string" || !processTemplateId) {
    throw new Error("clone_project_process: config.process_template_id is required");
  }

  const template = await prisma.processTemplate.findUnique({
    where: { id: processTemplateId },
    include: {
      project: {
        include: {
          sections: { orderBy: { sortOrder: "asc" } },
          tasks: {
            where: { deletedAt: null },
            include: { checklistItems: { orderBy: { sortOrder: "asc" } } },
            orderBy: { sortOrder: "asc" },
          },
        },
      },
    },
  });
  if (!template) {
    throw new Error(`clone_project_process: process_template_id '${processTemplateId}' not found`);
  }
  if (template.workspaceId !== ctx.workspaceId) {
    throw new Error(`clone_project_process: target template is in a different workspace`);
  }

  // Resolve field mappings into per-column overrides + metadata extras.
  const projectOverrides: Record<string, unknown> = {};
  const metadataOverrides: Record<string, unknown> = {};
  const unknownFields: string[] = [];
  for (const [target, raw] of Object.entries(fieldMappings)) {
    const resolved = resolveValueRef(raw, ctx.masterResolver);
    if (resolved === undefined) continue; // skip unmapped — don't write nulls
    if (PROJECT_SCALAR_FIELDS.has(target)) {
      projectOverrides[target] = typeof resolved === "string" ? resolved : String(resolved);
    } else if (target.startsWith("metadata.")) {
      const metaKey = target.slice("metadata.".length);
      metadataOverrides[metaKey] = resolved;
    } else {
      unknownFields.push(target);
    }
  }
  if (unknownFields.length > 0) {
    throw new Error(
      `clone_project_process: unknown projectField(s) [${unknownFields.join(", ")}]. ` +
      `Valid: ${[...PROJECT_SCALAR_FIELDS].join(", ")}, or "metadata.<any>".`,
    );
  }

  const sourceProject = template.project;
  const cloneName = (projectOverrides["name"] as string | undefined)
    ?? `${sourceProject.name} — ${new Date().toISOString().slice(0, 10)}`;
  // Generate a unique slug — append a base36 timestamp to avoid races.
  const cloneSlug = `${sourceProject.slug}-${Date.now().toString(36)}`;

  const gate = await assertCanCreate(prisma, { workspaceId: template.workspaceId }, "project", {
    actorUserId: ctx.userId,
  });
  if (!gate.ok) {
    throw new Error(gate.error.message);
  }

  // The project belongs to whoever started the run, also when somebody else's step makes it (spec 086).
  const run = await prisma.formProcessInstance.findUnique({ where: { id: ctx.instanceId }, select: { triggeredById: true } });

  // Tasks created in the transaction are published after it commits (a rollback publishes nothing).
  const taskChanges: TaskChange[] = [];
  const result = await prisma.$transaction(async (tx) => {
    const newProject = await createProjectWithOwner(tx, run?.triggeredById ?? ctx.userId, {
      workspaceId: template.workspaceId,
      name: cloneName,
      slug: cloneSlug,
      description: (projectOverrides["description"] as string | undefined) ?? sourceProject.description,
      color: (projectOverrides["color"] as string | undefined) ?? sourceProject.color,
      icon: (projectOverrides["icon"] as string | undefined) ?? sourceProject.icon,
      defaultView: sourceProject.defaultView,
      processTemplateId: template.id,
      sourceFormProcessInstanceId: ctx.instanceId,
      // Carry the source project's PMO document over so every spawned
      // instance starts with the same authored doc structure (charter,
      // scope, deliverables, etc.) — admins author the doc once on the
      // template project and every run-time spawn inherits it.
      documentSections: (sourceProject.documentSections ?? Prisma.JsonNull) as Prisma.InputJsonValue,
      metadata: Object.keys(metadataOverrides).length > 0
        ? (metadataOverrides as Prisma.InputJsonValue)
        : (sourceProject.metadata ?? Prisma.JsonNull),
    });

    // Clone sections (preserves the workflow structure).
    const sectionMap = new Map<string, string>();
    for (const section of sourceProject.sections) {
      const newSection = await tx.section.create({
        data: {
          projectId: newProject.id,
          name: section.name,
          color: section.color,
          sortOrder: section.sortOrder,
          isCollapsed: section.isCollapsed,
          parentSectionId: null,
        },
      });
      sectionMap.set(section.id, newSection.id);
    }

    // Clone top-level tasks. Mirrors process/template.service.cloneTemplate's v1
    // behaviour — subtasks are deferred since the form-process payload doesn't
    // typically need them.
    for (const task of sourceProject.tasks) {
      if (task.parentTaskId) continue;
      const newSectionId = task.sectionId ? sectionMap.get(task.sectionId) ?? null : null;
      taskChanges.push(
        await insertTaskRow(
          tx,
          {
            projectId: newProject.id,
            workspaceId: template.workspaceId,
            sectionId: newSectionId ?? undefined,
            title: task.title,
            description: (task.description as Prisma.InputJsonValue | null) ?? undefined,
            status: "todo",
            priority: task.priority,
            creatorId: ctx.userId,
            dueDate: null,
            startDate: null,
            sortOrder: task.sortOrder,
            globalSortOrder: task.globalSortOrder,
          },
          ctx.userId,
        ),
      );
    }

    return newProject;
  });

  await publishProjectsCreated(prisma, result.workspaceId, [result.id]);
  await publishTaskChanges(prisma, taskChanges);

  return {
    spawnedProjectId: result.id,
    spawnedProjectName: result.name,
    spawnedProjectSlug: result.slug,
    processTemplateId: template.id,
  };
}
