import type { MemberRole, PrismaClient } from "@prisma/client";
import type { AppComponent, AppInstanceRecord, AppWire } from "@axon/shared-types";
import { getPageAccess, getProjectAccess, pageWhere, projectWhere, type PageAccess, type ProjectAccess } from "../project-access/index.js";
import { checkPageAccess } from "../page/page-permission.service.js";

// The projects and pages behind an app (spec 086). An app is open to everybody who may use it; what it points to is not.
// A component, wire or record about a closed project or page stays in every answer, marked `closed`, without names and ids.

export type Part = { kind: "PROJECT" | "PAGE"; id: string };

/** What one person sees of the workspace of the app. Asked once per request and handed on. */
export type AppReader = { projects: ProjectAccess; pages: PageAccess };

export type SeenComponent =
  | AppComponent
  | (Omit<AppComponent, "primitiveId" | "label"> & { primitiveId: null; label: null; closed: true });
export type SeenWire = AppWire & { closed?: true };
export type SeenInstance = AppInstanceRecord | (Omit<AppInstanceRecord, "name"> & { name: null; closed: true });

/** A part that stayed although it should be deleted with the app. A closed one is not named. */
export type KeptPart = Part | { kind: Part["kind"]; id: null; closed: true };

export const CLOSED_REFUSED = {
  code: "FORBIDDEN",
  message: "This belongs to a project or page you cannot open",
} as const;

export async function appReader(prisma: PrismaClient, userId: string, workspaceId: string): Promise<AppReader> {
  // An app keeps its records when a project is deleted; whoever could open the project keeps their names.
  const [projects, pages] = await Promise.all([
    getProjectAccess(prisma, userId, workspaceId, { withDeleted: true }),
    getPageAccess(prisma, userId, workspaceId),
  ]);
  return { projects, pages };
}

export type IsOpen = (part: Part) => boolean;

/** Which of these stored parts the person can open. */
export async function openParts(prisma: PrismaClient, reader: AppReader, parts: readonly Part[]): Promise<IsOpen> {
  const { projects, pages } = reader;
  const pageIds = parts.filter((part) => part.kind === "PAGE").map((part) => part.id);
  const rows =
    pages.all || pageIds.length === 0
      ? []
      : await prisma.page.findMany({ where: pageWhere(pages, { id: { in: pageIds } }), select: { id: true } });
  const openPages = new Set(rows.map((row) => row.id));
  return (part) =>
    part.kind === "PROJECT" ? projects.all || projects.projectIds.includes(part.id) : pages.all || openPages.has(part.id);
}

/** Whether the person may make this a part of an app: it is in the workspace, not deleted, and open to them. */
export async function mayAddPart(prisma: PrismaClient, userId: string, workspaceId: string, part: Part): Promise<boolean> {
  const { id } = part;
  const row =
    part.kind === "PROJECT"
      ? await prisma.project.findFirst({ where: projectWhere(await getProjectAccess(prisma, userId, workspaceId), { id }), select: { id: true } })
      : await prisma.page.findFirst({ where: pageWhere(await getPageAccess(prisma, userId, workspaceId), { id, deletedAt: null }), select: { id: true } });
  return row !== null;
}

/**
 * Deleting an app never reaches further than the person's own rights: a project goes with it only for owners and admins
 * who can open it, a page only for somebody who may edit it, as when they delete it directly. The rest is kept and named.
 */
export async function partsToDelete(
  prisma: PrismaClient,
  person: { userId: string; role: MemberRole; workspaceId: string },
  parts: readonly Part[],
): Promise<{ isDeleted: IsOpen; kept: KeptPart[] }> {
  const ids = (kind: Part["kind"]) => ({ id: { in: parts.filter((part) => part.kind === kind).map((part) => part.id) } });
  const live = { workspaceId: person.workspaceId, deletedAt: null };
  const [isOpen, projects, pages] = await Promise.all([
    appReader(prisma, person.userId, person.workspaceId).then((reader) => openParts(prisma, reader, parts)),
    prisma.project.findMany({ where: { ...ids("PROJECT"), ...live }, select: { id: true } }),
    prisma.page.findMany({ where: { ...ids("PAGE"), ...live }, select: { id: true } }),
  ]);
  const existing = new Set([...projects, ...pages].map((row) => row.id));
  const deleted = new Set<string>();
  const kept: KeptPart[] = [];
  for (const part of parts) {
    if (!isOpen(part)) {
      kept.push({ kind: part.kind, id: null, closed: true });
      continue;
    }
    if (!existing.has(part.id)) continue;
    const may =
      part.kind === "PROJECT"
        ? person.role === "OWNER" || person.role === "ADMIN"
        : await checkPageAccess(prisma, part.id, person.userId, "edit");
    if (may) deleted.add(part.id);
    else kept.push(part);
  }
  return { isDeleted: (part) => deleted.has(part.id), kept };
}

// ─── What each thing of an app points to, and how a closed one looks ─────────

export function partsOfComponent(component: Pick<AppComponent, "kind" | "primitiveId">): Part[] {
  const { kind, primitiveId } = component;
  return primitiveId !== null && (kind === "PROJECT" || kind === "PAGE") ? [{ kind, id: primitiveId }] : [];
}

export function seenComponent(component: AppComponent, isOpen: IsOpen): SeenComponent {
  if (partsOfComponent(component).every(isOpen)) return component;
  return { ...component, primitiveId: null, label: null, config: {}, closed: true };
}

/** The settings that name a project or page, for the actions that read them. */
const WIRE_SETTINGS: Record<string, { key: string; kind: Part["kind"] }[]> = {
  "task.create": [{ key: "projectId", kind: "PROJECT" }],
  "task.move_project": [{ key: "projectId", kind: "PROJECT" }],
  "page.create": [{ key: "projectId", kind: "PROJECT" }, { key: "parentPageId", kind: "PAGE" }],
};

export function partsOfWire(wire: { targetAction: string; actionConfig: Record<string, unknown> }): Part[] {
  return (WIRE_SETTINGS[wire.targetAction] ?? []).flatMap(({ key, kind }) => {
    const id = wire.actionConfig[key];
    return typeof id === "string" && id.trim() !== "" ? [{ kind, id }] : [];
  });
}

export function seenWire(wire: AppWire, isOpen: IsOpen): SeenWire {
  return partsOfWire(wire).every(isOpen) ? wire : { ...wire, actionConfig: {}, closed: true };
}

export function partsOfInstance(instance: { projectId: string | null; pageId: string | null }): Part[] {
  const parts: Part[] = [];
  if (instance.projectId !== null) parts.push({ kind: "PROJECT", id: instance.projectId });
  if (instance.pageId !== null) parts.push({ kind: "PAGE", id: instance.pageId });
  return parts;
}

/** A record is usually named like the project or page made for it, so its name is hidden with them. */
export function seenInstance(instance: AppInstanceRecord, isOpen: IsOpen): SeenInstance {
  const closed = partsOfInstance(instance).filter((part) => !isOpen(part));
  if (closed.length === 0) return instance;
  const isClosed = (kind: Part["kind"]) => closed.some((part) => part.kind === kind);
  return {
    ...instance,
    name: null,
    metadata: {},
    projectId: isClosed("PROJECT") ? null : instance.projectId,
    pageId: isClosed("PAGE") ? null : instance.pageId,
    closed: true,
  };
}
