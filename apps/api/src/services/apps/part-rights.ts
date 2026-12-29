import type { MemberRole, PrismaClient } from "@prisma/client";
import type { AppPart, AppPartKind } from "@axon/shared-types";
import type { SocketService } from "../../lib/socket-service.js";
import { deleteSubCalendar } from "../calendar/sub-calendar.service.js";
import { callerMayEditSubCalendar } from "../calendar/calendar-event.service.js";
import { openCalendars } from "../calendar/sub-calendar-access.service.js";
import { readableForms } from "../form-process/step-holder-access.js";
import { archiveTemplate } from "../form-process/template.service.js";
import { deleteForm, deleteSubmission } from "../form.service.js";
import { checkPageAccess } from "../page/page-permission.service.js";
import { notifyPageAccessChanged } from "../page/live/access-notify.js";
import { decideScopedAccess, getCapabilityScope, hasCapability } from "../permission-resolver.service.js";
import { openProject, pageWhere, type PageAccess, type ProjectAccess } from "../project-access/index.js";
import { publishProjectDeleted } from "../project-events.js";

// One row for each kind of thing an app is made of or a record points to (spec 088): who sees it, whether it is still
// there, and who deletes it with the app. Using an app gives no right to its parts; each asks what its own screen asks.

/** What one person sees of the workspace of the app. Asked once per request and handed on. */
export type AppReader = { userId: string; workspaceId: string; projects: ProjectAccess; pages: PageAccess };
export type AppPerson = { userId: string; role: MemberRole; workspaceId: string };

type Sees = (id: string) => boolean;
type Ids = string[];

type PartRule = {
  /** Which of these stored parts the person sees. One question for all of them: a list asks for many at once. */
  sees: (prisma: PrismaClient, reader: AppReader, ids: Ids) => Promise<Sees>;
  /** Those that exist in the workspace and are not deleted. */
  existing: (prisma: PrismaClient, workspaceId: string, ids: Ids) => Promise<{ id: string }[]>;
  /** Null for a kind that is never deleted with an app. `run` answers why it failed, or null. */
  deletion: null | {
    may: (prisma: PrismaClient, person: AppPerson, id: string) => Promise<boolean>;
    run: (prisma: PrismaClient, person: AppPerson, id: string, socket: SocketService | null) => Promise<string | null>;
  };
};

const all: Sees = () => true;
const none: Sees = () => false;
const among = (ids: Iterable<string>): Sees => {
  const set = new Set(ids);
  return (id) => set.has(id);
};
const messageOf = (result: object): string | null => ("error" in result && "message" in result ? String(result.message) : null);

/** The right to change what this person made, with its reach. */
async function reaches(prisma: PrismaClient, { userId, workspaceId }: AppPerson, right: string, makerId: string | undefined) {
  return (await decideScopedAccess(prisma, userId, workspaceId, right, [makerId])) === "allowed";
}

/** Of things that are gone nothing is hidden: a record of an app keeps its name when its answer or page is deleted for good. */
const allBut = (existing: Ids, open: Sees): Sees => {
  const closed = new Set(existing.filter((id) => !open(id)));
  return (id) => !closed.has(id);
};

export const PART_RULES = {
  PROJECT: {
    sees: async (_prisma, { projects }) => (projects.all ? all : among(projects.projectIds)),
    existing: (prisma, workspaceId, ids) => prisma.project.findMany({ where: { id: { in: ids }, workspaceId, deletedAt: null }, select: { id: true } }),
    deletion: {
      may: async (prisma, { userId }, id) => !("error" in (await openProject(prisma, id, userId, "delete_projects"))),
      run: async (prisma, { userId, workspaceId }, id) => {
        await prisma.project.update({ where: { id }, data: { deletedAt: new Date(), deletedById: userId } });
        await publishProjectDeleted({ id, workspaceId });
        return null;
      },
    },
  },
  PAGE: {
    sees: async (prisma, { pages }, ids) => {
      if (pages.all) return all;
      const [existing, open] = await Promise.all([
        prisma.page.findMany({ where: { id: { in: ids } }, select: { id: true } }),
        prisma.page.findMany({ where: pageWhere(pages, { id: { in: ids } }), select: { id: true } }),
      ]);
      return allBut(existing.map((row) => row.id), among(open.map((row) => row.id)));
    },
    existing: (prisma, workspaceId, ids) => prisma.page.findMany({ where: { id: { in: ids }, workspaceId, deletedAt: null }, select: { id: true } }),
    deletion: {
      may: (prisma, { userId }, id) => checkPageAccess(prisma, id, userId, "edit"),
      run: async (prisma, { userId }, id) => {
        await prisma.page.update({ where: { id }, data: { deletedAt: new Date(), deletedById: userId } });
        notifyPageAccessChanged(id);
        return null;
      },
    },
  },
  FORM: {
    sees: async (prisma, { userId, workspaceId }) => {
      const forms = await readableForms(prisma, userId, workspaceId);
      return forms === "all" ? all : among(forms);
    },
    existing: (prisma, workspaceId, ids) => prisma.form.findMany({ where: { id: { in: ids }, workspaceId, deletedAt: null }, select: { id: true } }),
    deletion: {
      may: async (prisma, person, id) =>
        reaches(prisma, person, "delete_forms", (await prisma.form.findUnique({ where: { id }, select: { createdById: true } }))?.createdById),
      run: async (prisma, _person, id) => messageOf(await deleteForm(prisma, id)),
    },
  },
  PROCESS: {
    sees: async (prisma, { userId, workspaceId }) => ((await hasCapability(prisma, userId, workspaceId, "view_processes")) ? all : none),
    existing: (prisma, workspaceId, ids) => prisma.formProcessTemplate.findMany({ where: { id: { in: ids }, workspaceId }, select: { id: true } }),
    deletion: {
      may: async (prisma, person, id) =>
        reaches(prisma, person, "manage_process_status", (await prisma.formProcessTemplate.findUnique({ where: { id }, select: { createdById: true } }))?.createdById),
      run: async (prisma, _person, id) => messageOf(await archiveTemplate(prisma, id)),
    },
  },
  SUB_CALENDAR: {
    sees: async (prisma, reader, ids) => among(await openCalendars(prisma, reader, ids)),
    existing: (prisma, workspaceId, ids) => prisma.subCalendar.findMany({ where: { id: { in: ids }, workspaceId, deletedAt: null }, select: { id: true } }),
    deletion: {
      may: async (prisma, caller, id) => {
        const calendar = await prisma.subCalendar.findUnique({ where: { id }, select: { id: true, workspaceId: true, scope: true, createdById: true } });
        return calendar !== null && callerMayEditSubCalendar(prisma, calendar, caller);
      },
      run: async (prisma, caller, id, socket) => {
        const result = await deleteSubCalendar(prisma, socket, id, caller);
        return result.ok ? null : result.error.message;
      },
    },
  },
  WORKFLOW: {
    // Every member reads the workflows of the workspace, a guest none (workflowForViewer).
    sees: async (prisma, { userId, workspaceId }) =>
      (await prisma.workspaceMember.count({ where: { workspaceId, userId, isActive: true, role: { not: "GUEST" } } })) > 0 ? all : none,
    existing: (prisma, workspaceId, ids) => prisma.workflow.findMany({ where: { id: { in: ids }, workspaceId }, select: { id: true } }),
    deletion: null,
  },
  FORM_SUBMISSION: {
    // Whoever may manage the answers of the form, and everybody their own answer.
    sees: async (prisma, { userId, workspaceId }, ids) => {
      const right = "manage_form_submissions";
      if ((await getCapabilityScope(prisma, userId, workspaceId, right)) === "workspace") return all;
      const rows = await prisma.formSubmission.findMany({
        where: { id: { in: ids } },
        select: { id: true, submitterId: true, form: { select: { createdById: true } }, page: { select: { ownerId: true } } },
      });
      const makerOf = (row: (typeof rows)[number]) => row.form?.createdById ?? row.page?.ownerId;
      const makers = [...new Set(rows.flatMap((row) => makerOf(row) ?? []))];
      const decisions = await Promise.all(makers.map((maker) => decideScopedAccess(prisma, userId, workspaceId, right, [maker])));
      const reached = new Set(makers.filter((_, i) => decisions[i] === "allowed"));
      const open = among(rows.filter((row) => row.submitterId === userId || reached.has(makerOf(row) ?? "")).map((row) => row.id));
      return allBut(rows.map((row) => row.id), open);
    },
    existing: (prisma, workspaceId, ids) => prisma.formSubmission.findMany({ where: { id: { in: ids }, form: { workspaceId } }, select: { id: true } }),
    deletion: {
      may: async (prisma, person, id) => {
        const answer = await prisma.formSubmission.findUnique({ where: { id }, select: { form: { select: { createdById: true } } } });
        return reaches(prisma, person, "manage_form_submissions", answer?.form?.createdById);
      },
      run: async (prisma, _person, id) => {
        const answer = await prisma.formSubmission.findUnique({ where: { id }, select: { formId: true } });
        return messageOf(await deleteSubmission(prisma, answer?.formId ?? "", id));
      },
    },
  },
  PROCESS_INSTANCE: {
    // As requireInstanceReader: the right to view processes, or a step of this run.
    sees: async (prisma, { userId, workspaceId }, ids) => {
      if (await hasCapability(prisma, userId, workspaceId, "view_processes")) return all;
      const [existing, held] = await Promise.all([
        prisma.formProcessInstance.findMany({ where: { id: { in: ids } }, select: { id: true } }),
        prisma.formProcessInstance.findMany({
          where: { id: { in: ids }, nodeStates: { array_contains: [{ assigneeId: userId }] } },
          select: { id: true },
        }),
      ]);
      return allBut(existing.map((row) => row.id), among(held.map((row) => row.id)));
    },
    existing: (prisma, workspaceId, ids) => prisma.formProcessInstance.findMany({ where: { id: { in: ids }, workspaceId }, select: { id: true } }),
    deletion: null,
  },
  CALENDAR_EVENT: {
    sees: async (prisma, reader, ids) => {
      const events = await prisma.calendarEvent.findMany({ where: { id: { in: ids } }, select: { id: true, subCalendarId: true } });
      const calendars = await openCalendars(prisma, reader, [...new Set(events.map((event) => event.subCalendarId))]);
      const open = events.filter((event) => calendars.has(event.subCalendarId));
      return allBut(events.map((event) => event.id), among(open.map((event) => event.id)));
    },
    existing: (prisma, workspaceId, ids) =>
      prisma.calendarEvent.findMany({ where: { id: { in: ids }, deletedAt: null, subCalendar: { workspaceId, deletedAt: null } }, select: { id: true } }),
    deletion: null,
  },
} satisfies Record<AppPartKind, PartRule>;

export const ruleOf = (kind: AppPartKind): PartRule => PART_RULES[kind];

/** The ids of each kind among these parts, each once. */
export function byKind(parts: readonly AppPart[]): [AppPartKind, string[]][] {
  const ids = new Map<AppPartKind, Set<string>>();
  for (const { kind, id } of parts) ids.set(kind, (ids.get(kind) ?? new Set()).add(id));
  return [...ids].map(([kind, some]) => [kind, [...some]]);
}
