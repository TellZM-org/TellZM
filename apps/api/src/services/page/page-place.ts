import type { Prisma, PrismaClient } from "@prisma/client";
import { openProject, pageWhere, type AccessRefusal, type PageAccess } from "../project-access/index.js";
import { tableOpens } from "../base/table-access.js";
import { spaceRoleRefusal, spaceWriteRefusal } from "../space/space-permissions.service.js";
import { checkPageAccess } from "./page-permission.service.js";

// Where a page stands: its project and the page above it (spec 086 R15).

/** The page itself is open, so the answer is not "not found"; it does not say that a project is the reason. */
const REFUSED: AccessRefusal = { error: "FORBIDDEN", message: "Insufficient permissions" };
const PARENT_MISSING: AccessRefusal = { error: "NOT_FOUND", message: "Parent page not found" };
const PROJECT_MISSING: AccessRefusal = { error: "NOT_FOUND", message: "Project not found" };
const SPACE_MISSING: AccessRefusal = { error: "NOT_FOUND", message: "Space not found" };
const TABLE_MISSING: AccessRefusal = { error: "NOT_FOUND", message: "Table not found" };

/** Whether pages may be put into this project, or taken out of it. A page stays when its project is deleted. */
export async function mayChangePagesOf(prisma: PrismaClient, projectId: string | null, userId: string): Promise<boolean> {
  return projectId === null || "project" in (await openProject(prisma, projectId, userId, "take_part", { withDeleted: true }));
}

/**
 * The project of a page that `userId` puts below `parentPageId` or into `projectId`. A child page stands in the project
 * of its parent, whatever the request says. Asked again wherever something is made later (schedules, templates).
 */
export async function openPlace(
  prisma: PrismaClient,
  place: { workspaceId: string; userId: string; parentPageId?: string | null | undefined; projectId?: string | null | undefined },
): Promise<{ projectId: string | null } | AccessRefusal> {
  const { workspaceId, userId, parentPageId, projectId } = place;
  if (parentPageId) {
    const parent = await prisma.page.findFirst({ where: { id: parentPageId, workspaceId, deletedAt: null }, select: { projectId: true } });
    if (!parent || !(await checkPageAccess(prisma, parentPageId, userId, "view"))) return PARENT_MISSING;
    return (await mayChangePagesOf(prisma, parent.projectId, userId)) ? { projectId: parent.projectId } : REFUSED;
  }
  if (!projectId) return { projectId: null };
  const opened = await openProject(prisma, projectId, userId, "take_part");
  if ("error" in opened) return opened;
  return opened.project.workspaceId === workspaceId ? { projectId } : PROJECT_MISSING;
}

/**
 * Why `userId` may not list a page in this space, or null. It is like a new entry there: the contributor role is needed.
 * Whoever may edit a page may take it out of a space.
 */
export async function spacePlaceRefusal(prisma: PrismaClient, place: { workspaceId: string; userId: string; spaceId: string }): Promise<AccessRefusal | null> {
  const space = await prisma.space.findFirst({
    where: { id: place.spaceId, workspaceId: place.workspaceId, deletedAt: null },
    select: { id: true, tableId: true },
  });
  if (!space) return SPACE_MISSING;
  const message = await spaceRoleRefusal(prisma, space, place.userId, { kind: "contribute" });
  return message === null ? null : { error: "FORBIDDEN", message };
}

/** The projects that actions of a button, a template or an automation name. A `{{variable}}` is asked when it has a value. */
function projectsNamedIn(actions: unknown): Set<string> {
  const named = new Set<string>();
  for (const action of Array.isArray(actions) ? actions : []) {
    const projectId: unknown = action?.config?.projectId;
    if (typeof projectId === "string" && projectId !== "" && !projectId.includes("{{")) named.add(projectId);
  }
  return named;
}

/**
 * Whoever saves actions needs every project they create tasks in. A project that `stored` already names stays, so that
 * somebody else can change the label of a button. Whoever runs the actions is asked again.
 */
export async function actionProjectRefusal(
  prisma: PrismaClient,
  saver: { workspaceId: string; userId: string },
  actions: unknown,
  stored: unknown = [],
): Promise<AccessRefusal | null> {
  const known = projectsNamedIn(stored);
  for (const projectId of projectsNamedIn(actions)) {
    if (known.has(projectId)) continue;
    const place = await openPlace(prisma, { ...saver, projectId });
    if ("error" in place) return place;
  }
  return null;
}

function actionsOf(props: unknown): unknown[] {
  return typeof props === "object" && props !== null && "actions" in props && Array.isArray(props.actions) ? props.actions : [];
}

/** `actionProjectRefusal` for the buttons among blocks that somebody writes to a page. */
async function buttonProjectRefusal(
  prisma: PrismaClient,
  pageId: string,
  userId: string,
  blocks: readonly { props?: unknown }[],
): Promise<AccessRefusal | null> {
  const actions = blocks.flatMap((block) => actionsOf(block.props));
  if (projectsNamedIn(actions).size === 0) return null;
  const page = await prisma.page.findUnique({
    where: { id: pageId },
    select: { workspaceId: true, blocks: { where: { type: "button" }, select: { props: true } } },
  });
  if (!page) return null;
  return actionProjectRefusal(prisma, { workspaceId: page.workspaceId, userId }, actions, page.blocks.flatMap((block) => actionsOf(block.props)));
}

/** The table that a form on a page writes its answers into; null for any other block. */
function tableOfForm(props: unknown): string | null {
  if (typeof props !== "object" || props === null || !("targetType" in props) || props.targetType !== "base_table") return null;
  return "targetId" in props && typeof props.targetId === "string" && props.targetId !== "" ? props.targetId : null;
}

/** Why `userId` may not write entries into this table of the workspace, or null (spec 088). */
export async function tableTargetRefusal(
  prisma: PrismaClient,
  { workspaceId, userId, tableId }: { workspaceId: string; userId: string; tableId: string },
): Promise<AccessRefusal | null> {
  const table = await prisma.baseTable.findFirst({ where: { id: tableId, workspaceId, deletedAt: null }, select: { id: true } });
  if (!table || !(await tableOpens(prisma, userId, tableId))) return TABLE_MISSING;
  const message = await spaceWriteRefusal(prisma, tableId, userId, { kind: "contribute" });
  return message === null ? null : { error: "FORBIDDEN", message };
}

/**
 * Whoever points a form at a table must be able to write there. A table that a form of the page writes into already
 * stays. The form asks again at every answer, for the person who last changed it (page-form.service.ts): a change
 * through the live document is not asked here.
 */
async function formTableRefusal(
  prisma: PrismaClient,
  pageId: string,
  userId: string,
  blocks: readonly { props?: unknown }[],
): Promise<AccessRefusal | null> {
  const wanted = new Set(blocks.flatMap((block) => tableOfForm(block.props) ?? []));
  if (wanted.size === 0) return null;
  const page = await prisma.page.findUnique({
    where: { id: pageId },
    select: { workspaceId: true, blocks: { where: { type: "form" }, select: { props: true } } },
  });
  if (!page) return null;
  for (const block of page.blocks) wanted.delete(tableOfForm(block.props) ?? "");
  for (const tableId of wanted) {
    const refusal = await tableTargetRefusal(prisma, { workspaceId: page.workspaceId, userId, tableId });
    if (refusal) return refusal;
  }
  return null;
}

/**
 * Several people changed a page between two saves of its live document, and nobody knows who pointed a form at its table.
 * Of those who may not write there, one signs it, and it saves no answers. Without such a person the last one signs.
 */
export async function signersOfForms(
  prisma: PrismaClient,
  page: { id: string; workspaceId: string },
  userIds: readonly string[],
  blocks: readonly { id: string; props?: unknown }[],
): Promise<Map<string, string>> {
  const signers = new Map<string, string>();
  const forms = blocks.filter((block) => tableOfForm(block.props) !== null);
  if (userIds.length < 2 || forms.length === 0) return signers;
  const stored = await prisma.pageBlock.findMany({ where: { pageId: page.id, id: { in: forms.map(({ id }) => id) } }, select: { id: true, props: true } });
  for (const { id, props } of forms) {
    const tableId = tableOfForm(props);
    if (tableId === null || tableOfForm(stored.find((row) => row.id === id)?.props) === tableId) continue;
    for (const userId of userIds) {
      if (!(await tableTargetRefusal(prisma, { workspaceId: page.workspaceId, userId, tableId }))) continue;
      signers.set(id, userId);
      break;
    }
  }
  return signers;
}

/** What blocks that somebody writes to a page may point at: the projects of buttons, the tables of forms. */
export async function blockTargetRefusal(
  prisma: PrismaClient,
  pageId: string,
  userId: string,
  blocks: readonly { props?: unknown }[],
): Promise<AccessRefusal | null> {
  return (await buttonProjectRefusal(prisma, pageId, userId, blocks)) ?? (await formTableRefusal(prisma, pageId, userId, blocks));
}

/** The tables that "create records" actions name. A `{{variable}}` is asked when it has a value. */
function tablesNamedIn(actions: unknown): Set<string> {
  const named = new Set<string>();
  for (const action of Array.isArray(actions) ? actions : []) {
    const tableId: unknown = action?.type === "create_records" ? action.config?.tableId : undefined;
    if (typeof tableId === "string" && tableId !== "" && !tableId.includes("{{")) named.add(tableId);
  }
  return named;
}

/** `actionProjectRefusal` for the tables that actions create records in. */
export async function actionTableRefusal(
  prisma: PrismaClient,
  saver: { workspaceId: string; userId: string },
  actions: unknown,
  stored: unknown = [],
): Promise<AccessRefusal | null> {
  const known = tablesNamedIn(stored);
  for (const tableId of tablesNamedIn(actions)) {
    const refusal = known.has(tableId) ? null : await tableTargetRefusal(prisma, { ...saver, tableId });
    if (refusal) return refusal;
  }
  return null;
}

export function isOpenProject(access: PageAccess, projectId: string): boolean {
  return access.all || access.projectIds.includes(projectId);
}

/** A page shared out of a closed project is shown without that project and without a closed page above it. */
export async function hideClosedPlaces<T extends { parentPageId: string | null; projectId: string | null }>(
  prisma: PrismaClient,
  access: PageAccess,
  pages: T[],
): Promise<T[]> {
  if (access.all) return pages;
  const parentIds = [...new Set(pages.flatMap((page) => page.parentPageId ?? []))];
  const open = await prisma.page.findMany({ where: pageWhere(access, { id: { in: parentIds } }), select: { id: true } });
  const openIds = new Set(open.map((page) => page.id));
  return pages.map((page) => ({
    ...page,
    parentPageId: page.parentPageId !== null && openIds.has(page.parentPageId) ? page.parentPageId : null,
    projectId: page.projectId !== null && isOpenProject(access, page.projectId) ? page.projectId : null,
  }));
}

/** Pages directly below `parentPageId`; for null also open pages below a closed one, which would stand nowhere otherwise. */
export function belowPage(access: PageAccess, parentPageId: string | null): Prisma.PageWhereInput {
  if (access.all) return { parentPageId };
  if (parentPageId === null) return { OR: [{ parentPageId: null }, { parentPage: { NOT: pageWhere(access) } }] };
  return { parentPageId, parentPage: pageWhere(access) };
}
