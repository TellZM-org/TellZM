import type { PrismaClient } from "@prisma/client";
import { isActiveWorkspaceMember } from "../../lib/workspace-guard.js";
import { tableWhere } from "../base/table-access.js";
import { openCalendars } from "../calendar/sub-calendar-access.service.js";
import { whoMayBeTold, type NotificationAbout } from "../notification-about.js";
import { checkPageAccess } from "../page/page-permission.service.js";
import { decideScopedAccess, hasCapability } from "../permission-resolver.service.js";
import { canOpen, getPageAccess, getProjectAccess, pageWhere } from "../project-access/index.js";
import type { WorkflowEvent } from "./events.js";

// Who can open what an event, a run or a delivery is about (spec 086, R16; spec 088, FR-028). Things of a project follow the
// project. The others have a rule each: an answer the right to its form, a record its table, a calendar entry its calendar, a
// process the right to see processes. A deleted thing counts with the place it was in.

type EventOfItem = Pick<WorkflowEvent, "workspaceId" | "projectId" | "item">;

/** What an event is about, for the messages of its run too (spec 086, R16). */
export function aboutItem({ workspaceId, projectId, item }: EventOfItem): NonNullable<NotificationAbout> {
  if (item.kind === "page" && item.id !== null) return { pageId: item.id };
  if (item.kind === "project") return { workspaceId, projectId: item.id };
  return { workspaceId, projectId, taskId: item.kind === "task" ? item.id : null };
}

export type Item = {
  /** A kind of WORKFLOW_ITEM_KINDS. Null counts as "none"; one that is not known here is closed. */
  kind: string | null;
  id: string | null;
  projectId?: string | null | undefined;
  /** The form, table or calendar it belongs to, for a thing that is deleted for good or has no id of its own at hand. */
  sourceId?: string | null | undefined;
};

const SOURCE_KEYS: Record<string, string> = { submission: "formId", entry: "tableId", record: "tableId", event: "subCalendarId" };

export function textIn(data: unknown, key: string): string | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const value: unknown = (data as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

/** The item of an event, with the place its data names. */
export function itemOf(event: { projectId?: string | null; item: { kind: string; id: string | null }; data?: unknown }): Item {
  const key = SOURCE_KEYS[event.item.kind];
  return { ...event.item, projectId: event.projectId, sourceId: key === undefined ? null : textIn(event.data, key) };
}

/**
 * Whether a person can open one thing: the owner of a workflow and the creator of an app wire before anything runs, the
 * person who asks for a test, the maker of a subscription.
 */
export async function itemOpens(prisma: PrismaClient, userId: string, workspaceId: string, item: Item): Promise<boolean> {
  const { kind, id, projectId = null } = item;
  if (kind === "task" || kind === "project" || kind === "page") {
    return (await whoMayBeTold(prisma, [userId], aboutItem({ workspaceId, projectId, item: { kind, id } }))).has(userId);
  }
  return (await openItems(prisma, userId, workspaceId, [item])).has(item);
}

const ids = (values: Iterable<string | null | undefined>): string[] => [...new Set([...values].filter((id): id is string => Boolean(id)))];

/** Of these things, the ones a person can open: for lists, with one question per kind. */
export async function openItems<T extends Item>(
  prisma: PrismaClient,
  userId: string,
  workspaceId: string,
  items: readonly T[],
): Promise<Set<T>> {
  if (items.length === 0 || !(await isActiveWorkspaceMember(prisma, workspaceId, userId))) return new Set();
  const reader = { userId, workspaceId };
  const of = (...kinds: string[]) => items.filter((item) => item.kind !== null && kinds.includes(item.kind));
  const [access, projectOfTask, pages, submissions, records, events, processes] = await Promise.all([
    getProjectAccess(prisma, userId, workspaceId),
    projectsOfTasks(prisma, of("task")),
    openPages(prisma, reader, of("page")),
    openSubmissions(prisma, reader, of("submission")),
    openRecords(prisma, reader, of("entry", "record")),
    openEvents(prisma, reader, of("event")),
    openProcesses(prisma, reader, of("process")),
  ]);

  const opens = (item: T): boolean => {
    const { kind, id, projectId } = item;
    switch (kind) {
      case "task":
        // The task may have moved since; one deleted for good counts with the project it was in.
        return canOpen(access, { taskId: id, projectId: (id === null ? undefined : projectOfTask.get(id)) ?? projectId });
      case "project":
        return canOpen(access, { projectId: id });
      case "page":
        return id === null ? canOpen(access, { projectId }) : pages(id);
      case "submission":
        return submissions.has(item);
      case "entry":
      case "record":
        return records.has(item);
      case "event":
        return events.has(item);
      case "process":
        return processes.has(item);
      case "member":
      case "webhook":
      case "none":
      case null:
        return canOpen(access, { projectId });
      default:
        return false;
    }
  };
  return new Set(items.filter(opens));
}

type Reader = { userId: string; workspaceId: string };

async function projectsOfTasks(prisma: PrismaClient, items: readonly Item[]): Promise<Map<string, string>> {
  if (items.length === 0) return new Map();
  const tasks = await prisma.task.findMany({ where: { id: { in: ids(items.map((item) => item.id)) } }, select: { id: true, projectId: true } });
  return new Map(tasks.map((task) => [task.id, task.projectId]));
}

async function openPages(prisma: PrismaClient, { userId, workspaceId }: Reader, items: readonly Item[]): Promise<(id: string) => boolean> {
  if (items.length === 0) return () => false;
  const access = await getPageAccess(prisma, userId, workspaceId);
  if (access.all) return () => true;
  const rows = await prisma.page.findMany({ where: pageWhere(access, { id: { in: ids(items.map((item) => item.id)) } }), select: { id: true } });
  const open = new Set(rows.map((row) => row.id));
  return (id) => open.has(id);
}

/** An answer: "Manage form submissions" with its reach over the maker of the form. One of a form on a page: who may edit the page. */
async function openSubmissions(prisma: PrismaClient, { userId, workspaceId }: Reader, items: readonly Item[]): Promise<Set<Item>> {
  if (items.length === 0) return new Set();
  const rows = await prisma.formSubmission.findMany({
    where: { id: { in: ids(items.map((item) => item.id)) } },
    select: { id: true, formId: true, pageId: true, page: { select: { workspaceId: true } } },
  });
  const rowOf = new Map(rows.map((row) => [row.id, row]));
  const placeOf = (item: Item) => {
    const row = item.id === null ? undefined : rowOf.get(item.id);
    if (row === undefined) return { formId: item.sourceId ?? null, page: null };
    return { formId: row.formId, page: row.formId === null && row.page?.workspaceId === workspaceId ? row.pageId : null };
  };
  const forms = await prisma.form.findMany({
    where: { id: { in: ids(items.map((item) => placeOf(item).formId)) } },
    select: { id: true, workspaceId: true, createdById: true },
  });
  const formOf = new Map(forms.map((form) => [form.id, form]));

  // Many answers are of few forms and few makers: each is asked once.
  const reaches = once((makerId: string) =>
    decideScopedAccess(prisma, userId, workspaceId, "manage_form_submissions", [makerId]).then((decision) => decision === "allowed"),
  );
  const edits = once((pageId: string) => checkPageAccess(prisma, pageId, userId, "edit"));
  const open = new Set<Item>();
  for (const item of items) {
    const { formId, page } = placeOf(item);
    if (page !== null) {
      if (await edits(page)) open.add(item);
    } else if (formId !== null) {
      const form = formOf.get(formId);
      // Of a form that is deleted for good nobody is the maker: only the reach over the whole workspace is left.
      if ((form === undefined || form.workspaceId === workspaceId) && (await reaches(form?.createdById ?? ""))) open.add(item);
    }
  }
  return open;
}

function once(ask: (key: string) => Promise<boolean>): (key: string) => Promise<boolean> {
  const answers = new Map<string, Promise<boolean>>();
  return (key) => {
    const known = answers.get(key) ?? ask(key);
    answers.set(key, known);
    return known;
  };
}

/** A record or entry: its table. */
async function openRecords(prisma: PrismaClient, { userId, workspaceId }: Reader, items: readonly Item[]): Promise<Set<Item>> {
  if (items.length === 0) return new Set();
  const rows = await prisma.baseRecord.findMany({
    where: { id: { in: ids(items.map((item) => item.id)) } },
    select: { id: true, tableId: true },
  });
  const tableOf = new Map(rows.map((row) => [row.id, row.tableId]));
  const placeOf = (item: Item) => (item.id === null ? undefined : tableOf.get(item.id)) ?? item.sourceId ?? "";
  const tables = await prisma.baseTable.findMany({
    where: { AND: [await tableWhere(prisma, userId, workspaceId), { id: { in: ids(items.map(placeOf)) } }] },
    select: { id: true },
  });
  const open = new Set(tables.map((table) => table.id));
  return new Set(items.filter((item) => open.has(placeOf(item))));
}

/** A calendar entry: its calendar. */
async function openEvents(prisma: PrismaClient, { userId, workspaceId }: Reader, items: readonly Item[]): Promise<Set<Item>> {
  if (items.length === 0) return new Set();
  const rows = await prisma.calendarEvent.findMany({
    where: { id: { in: ids(items.map((item) => item.id)) } },
    select: { id: true, subCalendarId: true },
  });
  const calendarOf = new Map(rows.map((row) => [row.id, row.subCalendarId]));
  const placeOf = (item: Item) => (item.id === null ? undefined : calendarOf.get(item.id)) ?? item.sourceId ?? "";
  const open = await openCalendars(prisma, { userId, workspaceId }, ids(items.map(placeOf)));
  return new Set(items.filter((item) => open.has(placeOf(item))));
}

/** A run of a form process: "View processes", or a step of it that the person holds or held (`requireInstanceReader`). */
async function openProcesses(prisma: PrismaClient, { userId, workspaceId }: Reader, items: readonly Item[]): Promise<Set<Item>> {
  if (items.length === 0) return new Set();
  const [seesAll, runs] = await Promise.all([
    hasCapability(prisma, userId, workspaceId, "view_processes"),
    prisma.formProcessInstance.findMany({
      where: { id: { in: ids(items.map((item) => item.id)) } },
      select: { id: true, workspaceId: true, nodeStates: true },
    }),
  ]);
  const runOf = new Map(runs.map((run) => [run.id, run]));
  return new Set(
    items.filter((item) => {
      if (item.id === null) return false;
      const run = runOf.get(item.id);
      if (run === undefined) return seesAll;
      if (run.workspaceId !== workspaceId) return false;
      return seesAll || (Array.isArray(run.nodeStates) && run.nodeStates.some((step) => textIn(step, "assigneeId") === userId));
    }),
  );
}
