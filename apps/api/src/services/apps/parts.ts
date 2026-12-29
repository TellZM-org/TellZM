import type { PrismaClient } from "@prisma/client";
import type { AppComponent, AppInstanceRecord, AppKeptPart, AppPart, AppPartKind, AppWire } from "@axon/shared-types";
import { reportError } from "../../lib/instrument.js";
import type { SocketService } from "../../lib/socket-service.js";
import { getPageAccess, getProjectAccess } from "../project-access/index.js";
import { byKind, ruleOf, type AppPerson, type AppReader } from "./part-rights.js";

// The things behind an app (specs 086 and 088). An app is open to everybody who may use it; what it points to is not.
// A component, wire or record about something closed stays in every answer, marked `closed`, without names and ids.

export type { AppReader } from "./part-rights.js";

export type SeenComponent =
  | AppComponent
  | (Omit<AppComponent, "primitiveId" | "label"> & { primitiveId: null; label: null; closed: true });
export type SeenWire = AppWire & { closed?: true };
export type SeenInstance = AppInstanceRecord | (Omit<AppInstanceRecord, "name"> & { name: null; closed: true });

export const CLOSED_REFUSED = {
  code: "FORBIDDEN",
  message: "This belongs to something you cannot open",
} as const;

export async function appReader(prisma: PrismaClient, userId: string, workspaceId: string): Promise<AppReader> {
  // An app keeps its records when a project is deleted; whoever could open the project keeps their names.
  const [projects, pages] = await Promise.all([
    getProjectAccess(prisma, userId, workspaceId, { withDeleted: true }),
    getPageAccess(prisma, userId, workspaceId),
  ]);
  return { userId, workspaceId, projects, pages };
}

export type IsOpen = (part: AppPart) => boolean;

/** Which of these stored parts the person can open. */
export async function openParts(prisma: PrismaClient, reader: AppReader, parts: readonly AppPart[]): Promise<IsOpen> {
  const seen = new Map(
    await Promise.all(byKind(parts).map(async ([kind, ids]) => [kind, await ruleOf(kind).sees(prisma, reader, ids)] as const)),
  );
  return (part) => seen.get(part.kind)?.(part.id) ?? false;
}

/** Whether the person may make this a part of an app: it is in the workspace, not deleted, and open to them. */
export async function mayAddPart(prisma: PrismaClient, reader: AppReader, part: AppPart): Promise<boolean> {
  if ((await ruleOf(part.kind).existing(prisma, reader.workspaceId, [part.id])).length === 0) return false;
  return (await openParts(prisma, reader, [part]))(part);
}

const STAYS = {
  noRight: "Stays, because your role does not include deleting it.",
  never: "Stays: it is never deleted with the app.",
  failed: "Stays, because it could not be deleted.",
} as const;

/**
 * Deleting an app never reaches further than the person's own rights: each part goes with it only for somebody who may
 * delete it directly. The rest is kept and named, a closed one without its name.
 */
export async function partsToDelete(
  prisma: PrismaClient,
  person: AppPerson,
  parts: readonly AppPart[],
): Promise<{ deleted: AppPart[]; kept: AppKeptPart[] }> {
  const isOpen = await openParts(prisma, await appReader(prisma, person.userId, person.workspaceId), parts);
  const existing = new Map(
    await Promise.all(
      byKind(parts).map(async ([kind, ids]) => {
        const rows = await ruleOf(kind).existing(prisma, person.workspaceId, ids);
        return [kind, new Set(rows.map((row) => row.id))] as const;
      }),
    ),
  );
  const deleted: AppPart[] = [];
  const kept: AppKeptPart[] = [];
  for (const part of parts) {
    const { deletion } = ruleOf(part.kind);
    if (!isOpen(part)) kept.push({ kind: part.kind, id: null, closed: true, message: STAYS.noRight });
    else if (!existing.get(part.kind)?.has(part.id)) continue;
    else if (deletion === null) kept.push({ ...part, message: STAYS.never });
    else if (await deletion.may(prisma, person, part.id)) deleted.push(part);
    else kept.push({ ...part, message: STAYS.noRight });
  }
  return { deleted, kept };
}

/** Deletes what partsToDelete allowed, each through its own service. Answers which are gone; one that failed is kept. */
export async function deleteParts(
  prisma: PrismaClient,
  person: AppPerson,
  parts: readonly AppPart[],
  socket: SocketService | null,
): Promise<{ deleted: AppPart[]; kept: AppKeptPart[] }> {
  const deleted: AppPart[] = [];
  const kept: AppKeptPart[] = [];
  for (const part of parts) {
    const failure = await Promise.resolve(ruleOf(part.kind).deletion?.run(prisma, person, part.id, socket)).catch((err: unknown) => err ?? "failed");
    if (failure === null) deleted.push(part);
    else {
      reportError(failure instanceof Error ? failure : new Error(String(failure)), { tags: { area: "apps", op: "delete-part" }, extra: part });
      kept.push({ ...part, message: STAYS.failed });
    }
  }
  return { deleted, kept };
}

// ─── What each thing of an app points to, and how a closed one looks ─────────

export function partsOfComponent({ kind, primitiveId }: Pick<AppComponent, "kind" | "primitiveId">): AppPart[] {
  return primitiveId === null ? [] : [{ kind, id: primitiveId }];
}

export function seenComponent(component: AppComponent, isOpen: IsOpen): SeenComponent {
  if (partsOfComponent(component).every(isOpen)) return component;
  return { ...component, primitiveId: null, label: null, config: {}, closed: true };
}

/** The settings that name a project or page, for the actions that read them. */
const WIRE_SETTINGS: Record<string, { key: string; kind: AppPartKind }[]> = {
  "task.create": [{ key: "projectId", kind: "PROJECT" }],
  "task.move_project": [{ key: "projectId", kind: "PROJECT" }],
  "page.create": [{ key: "projectId", kind: "PROJECT" }, { key: "parentPageId", kind: "PAGE" }],
};

export function partsOfWire(wire: { targetAction: string; actionConfig: Record<string, unknown> }): AppPart[] {
  return (WIRE_SETTINGS[wire.targetAction] ?? []).flatMap(({ key, kind }) => {
    const id = wire.actionConfig[key];
    return typeof id === "string" && id.trim() !== "" ? [{ kind, id }] : [];
  });
}

export function seenWire(wire: AppWire, isOpen: IsOpen): SeenWire {
  return partsOfWire(wire).every(isOpen) ? wire : { ...wire, actionConfig: {}, closed: true };
}

type Pointers = Pick<AppInstanceRecord, "projectId" | "pageId" | "formSubmissionId" | "processInstanceId" | "calendarEventIds">;

/** The field of a record that holds the id, for the kinds of which it has one. */
const POINTERS = {
  PROJECT: "projectId",
  PAGE: "pageId",
  FORM_SUBMISSION: "formSubmissionId",
  PROCESS_INSTANCE: "processInstanceId",
} as const;
type PointerKind = keyof typeof POINTERS;
const POINTER_KINDS: readonly PointerKind[] = ["PROJECT", "PAGE", "FORM_SUBMISSION", "PROCESS_INSTANCE"];

export function partsOfInstance(instance: Pointers): AppPart[] {
  const single = POINTER_KINDS.flatMap((kind) => {
    const id = instance[POINTERS[kind]];
    return id === null ? [] : [{ kind, id }];
  });
  return [...single, ...instance.calendarEventIds.map((id) => ({ kind: "CALENDAR_EVENT" as const, id }))];
}

/** A record is usually named like the project made for it or the answer it came from, so its name is hidden with them. */
export function seenInstance(instance: AppInstanceRecord, isOpen: IsOpen): SeenInstance {
  const closed = partsOfInstance(instance).filter((part) => !isOpen(part));
  if (closed.length === 0) return instance;
  const ifOpen = (kind: PointerKind) => {
    const id = instance[POINTERS[kind]];
    return id !== null && isOpen({ kind, id }) ? id : null;
  };
  return {
    ...instance,
    name: null,
    metadata: {},
    projectId: ifOpen("PROJECT"),
    pageId: ifOpen("PAGE"),
    formSubmissionId: ifOpen("FORM_SUBMISSION"),
    processInstanceId: ifOpen("PROCESS_INSTANCE"),
    calendarEventIds: instance.calendarEventIds.filter((id) => isOpen({ kind: "CALENDAR_EVENT", id })),
    closed: true,
    closedKinds: [...new Set(closed.map((part) => part.kind))],
  };
}
