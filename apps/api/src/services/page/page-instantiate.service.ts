import type { PrismaClient } from "@prisma/client";
import type { DetailedResult, ServiceResult } from "../../lib/service-result.js";
import { blockPlainText } from "@axon/page-doc";
import { assertCanCreate } from "../../edition/entitlements.js";
import { resolveTemplateVariables } from "../../lib/token-resolver.js";
import { filterBlockTree } from "./page-condition.service.js";
import { executeTemplateActions } from "./page-template-action.service.js";
import { publishProjectsCreated } from "../project-events.js";
import { publishTaskChanges, type TaskChange } from "../task-events.js";
import { createBlocksRaw } from "./page-block.service.js";
import { readTemplateBlocks } from "./template-blocks.js";
import { rowsOfDocument } from "./document-rows.js";
import { checkPageAccess } from "./page-permission.service.js";
import { openPlace, scheduledPlace } from "./page-place.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A version's blocks as a new page gets them (spec 079, T047): read in the one
 * block format (the stored version is never rewritten), the conditions applied
 * by index, then `{{token}}` replaced in every string of the normalised JSON,
 * so a value is literal text (its Markdown markers are not read as formatting),
 * and read once more so a token that left a text empty, or filled it with a
 * number, gives a valid block.
 */
function blocksForPage(
  stored: unknown,
  conditions: unknown[],
  variableValues: Record<string, unknown>,
  locale: string | undefined,
): { blocks: unknown[]; warnings: string[] } {
  const read = readTemplateBlocks(stored);
  const filtered = filterBlockTree(read, conditions, variableValues);
  // A paragraph block holding a whole document (an old version) becomes its typed blocks (T107). The conditions
  // name the stored blocks by index, so the split comes after them, from the stored blocks they kept.
  const storedList: unknown[] = Array.isArray(stored) ? stored : [];
  const kept: unknown[] = [];
  let at = 0;
  read.forEach((block, index) => {
    if (at < filtered.length && filtered[at] === block) {
      kept.push(storedList[index]);
      at += 1;
    }
  });
  const split = kept.flatMap((entry) => (isRecord(entry) && typeof entry.type === "string" ? rowsOfDocument({ ...entry, type: entry.type }) : [entry]));
  const { resolved, warnings } = resolveTemplateVariables(readTemplateBlocks(split), variableValues, locale);
  return { blocks: readTemplateBlocks(resolved), warnings };
}

type InstantiateResult = {
  page: { id: string; title: string };
  actions: { type: string; status: string; output?: unknown; error?: string }[];
  warnings: string[];
};

export async function instantiateTemplate(
  prisma: PrismaClient,
  templateId: string,
  userId: string,
  input: {
    variableValues: Record<string, unknown>;
    parentPageId?: string;
    projectId?: string;
    idempotencyKey?: string;
    workspaceId?: string;
  },
  opts: { system?: boolean } = {},
): Promise<DetailedResult<InstantiateResult>> {
  const template = await prisma.pageTemplate.findFirst({
    where: { id: templateId, deletedAt: null },
    include: {
      versions: {
        where: { version: undefined },
        orderBy: { version: "desc" },
        take: 1,
      },
    },
  });
  if (!template) return { error: "NOT_FOUND", message: "Template not found" };

  const version = template.versions[0];
  if (!version) return { error: "NOT_FOUND", message: "No published version" };

  const actions = version.actions as { type: string; config: Record<string, unknown>; order: number }[];
  const conditions = version.conditions as unknown[];

  const { blocks: resolved, warnings } = blocksForPage(version.blocks, conditions, input.variableValues, template.locale);

  const titleBlock = resolved
    .filter(isRecord)
    .find((b) => b.type === "heading" && isRecord(b.props) && b.props.level === 1);
  let title = template.name;
  if (titleBlock) {
    // The title is the text of the level-1 heading, whatever shape its content is stored in.
    const rawTitle = blockPlainText({
      id: String(titleBlock.id ?? ""),
      type: "heading",
      content: titleBlock.content,
      props: titleBlock.props,
    });
    if (rawTitle) title = rawTitle;
  }
  title = title.replace(/\{\{(\w+)\}\}/g, (_, key) => {
    const val = input.variableValues[key];
    return val != null ? String(val) : `{{${key}}}`;
  });

  // ── Target workspace and the caller's standing there (spec 078 §2) ─────────
  //
  // The target is the template's own workspace for workspace templates, or the
  // caller-named one for global library templates — falling back to the
  // caller's first active membership (the fallback that used to live in the
  // route handler, moved here so every interactive caller — route, MCP tool —
  // gets the same rule). A workspace id in the BODY names a DESTINATION, so
  // membership of it is verified here: a stranger of the target workspace
  // answers the same NOT_FOUND as a missing template, and a guest is refused
  // the write (§2a "member other than guest") with 403. The destination, a
  // page above or a project, must be of that workspace and open to the caller.
  //
  // `opts.system` marks a system-triggered run (the schedule worker): the
  // schedule belongs to the workspace, so the run keeps going when its creator
  // has been deactivated, removed or demoted to guest. Only the caller-standing
  // checks are skipped — the target workspace must still be GIVEN (no
  // first-membership fallback), the destination must be of that workspace, and
  // the template, idempotency and billing checks all still apply.
  let resolvedWorkspaceId: string | null | undefined = template.workspaceId ?? input.workspaceId;
  if (!resolvedWorkspaceId && !opts.system) {
    const fallback = await prisma.workspaceMember.findFirst({
      where: { userId, isActive: true, workspace: { deletedAt: null } },
      select: { workspaceId: true },
    });
    if (fallback) resolvedWorkspaceId = fallback.workspaceId;
  }
  if (!resolvedWorkspaceId) return { error: "VALIDATION", message: "Workspace ID is required for global templates" };
  const workspaceId: string = resolvedWorkspaceId;

  if (!opts.system) {
    const membership = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
      select: {
        isActive: true,
        role: true,
        workspace: { select: { deletedAt: true } },
        user: { select: { deletedAt: true } },
      },
    });
    if (
      membership === null ||
      !membership.isActive ||
      membership.workspace.deletedAt !== null ||
      membership.user.deletedAt !== null
    ) {
      return { error: "NOT_FOUND", message: "Template not found" };
    }
    if (membership.role === "GUEST") {
      return { error: "FORBIDDEN", message: "You do not have permission to do this" };
    }
  }

  const destination = { workspaceId, parentPageId: input.parentPageId, projectId: input.projectId };
  const place = await (opts.system ? scheduledPlace(prisma, destination) : openPlace(prisma, { ...destination, userId }));
  if ("error" in place) return place;

  // Idempotent replay, AFTER the caller's standing is verified and bound to
  // the RESOLVED TARGET workspace: the key is globally unique across
  // TemplateInstance rows, so a member of B repeating a key first used against
  // A gets a bare VALIDATION error — never A's page id or title — and creates
  // nothing. Only a replay for the SAME target workspace returns the page, and
  // only to somebody who can open it.
  if (input.idempotencyKey) {
    const existing = await prisma.templateInstance.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
      include: { page: { select: { id: true, title: true, workspaceId: true } } },
    });
    if (existing) {
      if (existing.page.workspaceId === workspaceId && (await checkPageAccess(prisma, existing.page.id, userId, "view", { allowDeleted: true }))) {
        return { data: { page: existing.page, actions: [], warnings: ["Duplicate request — returning existing page"] } };
      }
      return { error: "VALIDATION", message: "Idempotency key already used" };
    }
  }

  const gate = await assertCanCreate(prisma, { workspaceId }, "page", {
    actorUserId: userId,
    adding: 1,
  });
  if (!gate.ok) return gate.error;

  // Tasks the template's actions create are published after the transaction commits.
  const taskChanges: TaskChange[] = [];
  const result = await prisma.$transaction(async (tx) => {
    const page = await tx.page.create({
      data: {
        workspaceId,
        parentPageId: input.parentPageId ?? null,
        projectId: place.projectId,
        title,
        icon: template.icon,
        ownerId: userId,
        status: "draft",
        properties: {},
      },
    });

    // Template blocks are stored rows being copied into a page: in the one block
    // format, or kept as they are when the package does not recognise their content.
    await createBlocksRaw(
      tx,
      page.id,
      resolved.map((entry, i) => {
        const block = isRecord(entry) ? entry : {};
        return {
          type: typeof block.type === "string" ? block.type : "paragraph",
          content: block.content ?? {},
          props: block.props ?? {},
          position: i,
          direction: "auto",
        };
      }),
      userId,
      { onUnrecognised: "keep" },
    );

    const actionResults = await executeTemplateActions(tx, actions, input.variableValues, userId, workspaceId, page.id, taskChanges, {
      scheduled: opts.system === true,
    });

    await tx.templateInstance.create({
      data: {
        pageId: page.id,
        templateId: template.id,
        versionId: version.id,
        variableValues: input.variableValues as object,
        upgradeStatus: "current",
        idempotencyKey: input.idempotencyKey ?? null,
      },
    });

    await tx.pageTemplate.update({
      where: { id: template.id },
      data: { installCount: { increment: 1 } },
    });

    return { page: { id: page.id, title: page.title }, actions: actionResults, warnings };
  });

  const projectIds = result.actions.flatMap(({ type, output }) => {
    if (type !== "create_project" || typeof output !== "object" || output === null || !("projectId" in output)) return [];
    return typeof output.projectId === "string" ? [output.projectId] : [];
  });
  await publishProjectsCreated(prisma, workspaceId, projectIds);
  await publishTaskChanges(prisma, taskChanges);
  return { data: result };
}

export async function previewTemplate(
  prisma: PrismaClient,
  templateId: string,
  variableValues: Record<string, unknown>,
): Promise<ServiceResult<{ blocks: unknown[]; actions: { type: string; config: Record<string, unknown> }[]; warnings: string[] }>> {
  const template = await prisma.pageTemplate.findFirst({
    where: { id: templateId, deletedAt: null },
    include: {
      versions: { orderBy: { version: "desc" }, take: 1 },
    },
  });
  if (!template) return { error: "NOT_FOUND", message: "Template not found" };

  const version = template.versions[0];
  if (!version) return { error: "NOT_FOUND", message: "No published version" };

  const conditions = version.conditions as unknown[];
  const actions = version.actions as { type: string; config: Record<string, unknown> }[];

  const { blocks, warnings } = blocksForPage(version.blocks, conditions, variableValues, template.locale);

  return { data: { blocks, actions, warnings } };
}
