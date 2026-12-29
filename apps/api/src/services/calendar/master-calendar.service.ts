// Master calendar aggregator (feature 055-master-calendar).
//
// Single read endpoint that pulls dated artefacts from across the workspace:
//   - Task          (by Task.dueDate)
//   - Project       (by explicit startDate/endDate; FALLBACK to MIN/MAX(task.dueDate))
//   - RoutineRun    (by scheduledAt, plus virtual projections capped at +12 months)
//   - FormProcessInstance (by slaDeadline, status='ACTIVE' only)
//   - PageSchedule  (by nextRunAt, isActive=true only)
//   - SubCalendar.events (recurrences expanded via recurrence.service)
//
// Returns a flat `CalendarEntry[]` plus a `meta` block (per-kind counts,
// sub-calendar list for the sidebar, routine projection cap flag).

import type { PrismaClient } from "@prisma/client";
import type {
  CalendarEntry,
  CalendarEntryKind,
  CalendarRangeMeta,
  CalendarRangeResponse,
  SubCalendarScope,
} from "@axon/shared-types";
import { capabilityToBool } from "@axon/shared-types";
import { aggregateCallerGrant, canViewSubCalendar } from "./permissions.js";
import {
  entitiesHiddenByCalendarFilter,
  entityIdsInSubCalendars,
} from "./sub-calendar-membership.service.js";
import { expandRecurringEvents } from "./recurrence.service.js";
import {
  endOfDay,
  projectRoutineRuns,
  rangeExceedsProjectionCap,
  type RoutineForProjection,
} from "./routine-projection.js";
import type { MemberRole } from "@prisma/client";
import { canOpen, getProjectAccess, projectWhere, taskWhere, type ProjectAccess } from "../project-access/index.js";
import { getEffectiveCapabilities } from "../permission-resolver.service.js";
import { nameOfRun, RUN_NAME_TEMPLATE } from "../form-process/run-projects.js";

export type QueryRangeInput = {
  workspaceId: string;
  callerUserId: string;
  callerRole: MemberRole | null;
  /** ISO date 'YYYY-MM-DD' */
  from: string;
  /** ISO date 'YYYY-MM-DD' */
  to: string;
  sources?: CalendarEntryKind[];
  /** When set, source-derived entries are restricted to this project. Sub-calendar events are unaffected. */
  projectId?: string;
  /** Specific sub-calendar IDs to include; if omitted, all viewable sub-calendars. */
  subCalendars?: string[];
  /** When true ("focus" mode), only entities WITH a membership in the
   * `subCalendars` set are included — items with no membership at all are
   * also hidden. When false (default), unlinked items still show, and only
   * items whose memberships all sit in hidden calendars get filtered out. */
  subCalendarsStrict?: boolean;
  /** Multi-select axis filters. When undefined / empty: no filter on that
   * axis. When non-empty: each source applies the filter where it makes
   * sense (see per-loader notes). */
  userIds?: string[];
  teamIds?: string[];
  projectIds?: string[];
  bucketIds?: string[];
};

const ALL_KINDS: CalendarEntryKind[] = [
  "task",
  "project",
  "routine_run",
  "form_instance",
  "page",
  "calendar_event",
];

const ICONS: Record<CalendarEntryKind, string> = {
  task: "task",
  project: "project",
  routine_run: "routine",
  form_instance: "form_instance",
  page: "page",
  calendar_event: "calendar_event",
};

const DEFAULT_COLOR: Record<CalendarEntryKind, string> = {
  task: "#FB923C",
  project: "#7C6FF7",
  routine_run: "#34D399",
  form_instance: "#FBBF24",
  page: "#60A5FA",
  calendar_event: "#7C6FF7",
};

/**
 * Aggregate all dated artefacts across the workspace for a date range.
 * Runs source queries in parallel; expands sub-calendar recurrences in memory.
 */
export async function queryRange(
  prisma: PrismaClient,
  input: QueryRangeInput,
): Promise<CalendarRangeResponse> {
  const fromDate = parseDate(input.from);
  // The last day counts in full: many things on the calendar carry a time.
  const toDate = endOfDay(parseDate(input.to));
  if (toDate.getTime() < fromDate.getTime()) {
    throw new Error("queryRange: from must be <= to");
  }

  const wantedKinds = new Set(input.sources?.length ? input.sources : ALL_KINDS);
  const want = (k: CalendarEntryKind) => wantedKinds.has(k);
  // Runs of routines and processes only for people who may view them. Only these two wait for the answer: tasks and
  // projects are most of a calendar, and waiting made the whole calendar slower (spec 088, walks.md).
  const rights = want("routine_run") || want("form_instance") ? getEffectiveCapabilities(prisma, input.callerUserId, input.workspaceId) : null;
  rights?.catch(() => undefined); // Awaited below; a missing workspace is reported before that.
  const mayView = async (right: "view_routines" | "view_processes") =>
    rights !== null && capabilityToBool((await rights).capabilities[right] ?? "none");

  const [ws, access] = await Promise.all([
    prisma.workspace.findUnique({ where: { id: input.workspaceId }, select: { id: true, timezone: true } }),
    getProjectAccess(prisma, input.callerUserId, input.workspaceId),
  ]);
  if (!ws) throw new Error("queryRange: workspace not found");

  // In which calendars a closed project stands shows nowhere, not even by an assigned task that comes and goes.
  const openOnly = (ids: ReadonlySet<string>) => new Set([...ids].filter((projectId) => canOpen(access, { projectId })));

  // Sub-calendar membership filter — applies only when the caller has
  // explicitly selected a subset of sub-calendars. Two modes:
  //
  //   STRICT (subCalendarsStrict=true) — "focus":
  //     Show only entities that have at least one membership in the visible
  //     set. Items with no memberships are also hidden. Used by the
  //     sidebar's Focus button.
  //
  //   LOOSE (default):
  //     Show items with no memberships AND items with at least one
  //     membership in the visible set. Items whose memberships ALL sit in
  //     hidden calendars are dropped. Used by the per-calendar checkbox.
  //
  // Result is exposed to the loaders as either an "allow set" (strict) or a
  // "hide set" (loose); never both. We pre-compute project + instance sets
  // here so the per-loader branches stay simple.
  const filterActive = !!input.subCalendars && input.subCalendars.length > 0;
  const strict = !!input.subCalendarsStrict;

  let allowedProjectIds: ReadonlySet<string> | null = null;
  let hiddenProjectIds: ReadonlySet<string> | null = null;
  let allowedInstanceIds: ReadonlySet<string> | null = null;
  let hiddenInstanceIds: ReadonlySet<string> | null = null;
  let allowedRoutineIds: ReadonlySet<string> | null = null;
  let hiddenRoutineIds: ReadonlySet<string> | null = null;

  if (filterActive && strict) {
    const [a, b, c] = await Promise.all([
      entityIdsInSubCalendars(prisma, "PROJECT", input.subCalendars!),
      entityIdsInSubCalendars(prisma, "PROCESS_INSTANCE", input.subCalendars!),
      entityIdsInSubCalendars(prisma, "ROUTINE", input.subCalendars!),
    ]);
    allowedProjectIds = openOnly(a);
    allowedInstanceIds = b;
    allowedRoutineIds = c;
  } else if (filterActive) {
    const [a, b, c] = await Promise.all([
      entitiesHiddenByCalendarFilter(prisma, input.workspaceId, "PROJECT", input.subCalendars!),
      entitiesHiddenByCalendarFilter(prisma, input.workspaceId, "PROCESS_INSTANCE", input.subCalendars!),
      entitiesHiddenByCalendarFilter(prisma, input.workspaceId, "ROUTINE", input.subCalendars!),
    ]);
    hiddenProjectIds = openOnly(a);
    hiddenInstanceIds = b;
    hiddenRoutineIds = c;
  }

  // Bucket filter — buckets are per-user, so resolve the caller's
  // BucketAssignment rows for the chosen bucket ids and convert to allow
  // sets keyed by entity type.
  let bucketAllowedTaskIds: ReadonlySet<string> | null = null;
  let bucketAllowedProjectIds: ReadonlySet<string> | null = null;
  if (input.bucketIds && input.bucketIds.length > 0) {
    const rows = await prisma.bucketAssignment.findMany({
      where: {
        userId: input.callerUserId,
        bucketId: { in: input.bucketIds },
      },
      select: { entityType: true, entityId: true },
    });
    const taskIds = new Set<string>();
    const projectIds = new Set<string>();
    for (const r of rows) {
      if (r.entityType === "TASK") taskIds.add(r.entityId);
      else if (r.entityType === "PROJECT") projectIds.add(r.entityId);
    }
    bucketAllowedTaskIds = taskIds;
    bucketAllowedProjectIds = projectIds;
  }

  // Run six independent queries in parallel.
  const [
    tasks,
    projectRows,
    runs,
    instances,
    schedules,
    subCalendars,
  ] = await Promise.all([
    want("task")
      ? loadTasks(prisma, access, input, fromDate, toDate, allowedProjectIds, hiddenProjectIds, bucketAllowedTaskIds)
      : Promise.resolve([]),
    want("project")
      ? loadProjects(prisma, access, input, fromDate, toDate, allowedProjectIds, hiddenProjectIds, bucketAllowedProjectIds)
      : Promise.resolve([]),
    want("routine_run")
      ? mayView("view_routines").then((may) => (may ? loadRoutineRuns(prisma, input, fromDate, toDate, allowedRoutineIds, hiddenRoutineIds) : []))
      : Promise.resolve([]),
    want("form_instance")
      ? mayView("view_processes").then((may) => (may ? loadFormInstances(prisma, access, input, fromDate, toDate, allowedInstanceIds, hiddenInstanceIds) : []))
      : Promise.resolve([]),
    want("page") ? loadPageSchedules(prisma, access, input, fromDate, toDate) : Promise.resolve([]),
    want("calendar_event") ? loadSubCalendars(prisma, input) : Promise.resolve([]),
  ]);

  // Convert each source set to CalendarEntry.
  const entries: CalendarEntry[] = [];

  for (const t of tasks) {
    entries.push({
      kind: "task",
      id: `task_${t.id}`,
      sourceId: t.id,
      title: t.title,
      startDate: isoDate(t.dueDate!),
      endDate: null,
      allDay: true,
      color: DEFAULT_COLOR.task,
      icon: ICONS.task,
      link: `/tasks/${t.id}`,
      meta: { projectId: t.projectId, status: t.status, priority: t.priority },
    });
  }

  for (const p of projectRows) {
    if (!p.startDate && !p.endDate) continue;
    entries.push({
      kind: "project",
      id: `project_${p.id}`,
      sourceId: p.id,
      title: p.name,
      startDate: isoDate(p.startDate ?? p.endDate!),
      endDate: p.endDate ? isoDate(p.endDate) : null,
      allDay: true,
      color: p.color ?? DEFAULT_COLOR.project,
      icon: ICONS.project,
      link: `/projects/${p.id}`,
      meta: {
        derived: p.derived,
        status: p.status,
      },
    });
  }

  for (const r of runs) {
    const timed =
      r.runHour !== null &&
      r.runHour !== undefined &&
      r.runMinute !== null &&
      r.runMinute !== undefined;
    const startTime = timed
      ? `${String(r.runHour).padStart(2, "0")}:${String(r.runMinute).padStart(2, "0")}`
      : undefined;
    entries.push({
      kind: "routine_run",
      id: r.virtualId ?? `routine_run_${r.id}`,
      sourceId: r.routineId,
      title: r.routineName,
      startDate: isoDate(r.scheduledAt),
      endDate: null,
      allDay: !timed,
      ...(startTime ? { startTime, endTime: undefined } : {}),
      color: r.routineColor ?? DEFAULT_COLOR.routine_run,
      icon: ICONS.routine_run,
      link: `/routines/${r.routineId}`,
      meta: { projected: r.projected },
    });
  }

  for (const i of instances) {
    entries.push({
      kind: "form_instance",
      id: `form_instance_${i.id}`,
      sourceId: i.id,
      title: i.title,
      startDate: isoDate(i.slaDeadline),
      endDate: null,
      allDay: true,
      color: DEFAULT_COLOR.form_instance,
      icon: ICONS.form_instance,
      link: `/processes/instances/${i.id}/process`,
      meta: { templateId: i.templateId },
    });
  }

  for (const s of schedules) {
    entries.push({
      kind: "page",
      id: `page_schedule_${s.id}`,
      sourceId: s.id,
      title: s.name,
      startDate: isoDate(s.nextRunAt),
      endDate: null,
      allDay: true,
      color: DEFAULT_COLOR.page,
      icon: ICONS.page,
      link: `/pages/templates/${s.templateId}`,
      meta: { templateId: s.templateId },
    });
  }

  // Sub-calendar events: expand recurrences in memory.
  if (want("calendar_event") && subCalendars.length > 0) {
    const allowedSubIds = new Set(
      input.subCalendars?.length ? input.subCalendars : subCalendars.map((s) => s.id),
    );
    const visibleSubs = subCalendars.filter((s) => allowedSubIds.has(s.id));
    const subById: Record<string, { id: string; name: string; color: string }> = {};
    for (const s of visibleSubs) subById[s.id] = { id: s.id, name: s.name, color: s.color };

    // Calendar events support a user filter (createdById). Team / project /
    // bucket axes don't apply to free-form events.
    const eventNonApplicableAxis =
      (input.bucketIds && input.bucketIds.length > 0)
      || (input.teamIds && input.teamIds.length > 0)
      || (input.projectIds && input.projectIds.length > 0);

    const eventRows = eventNonApplicableAxis ? [] : await prisma.calendarEvent.findMany({
      where: {
        subCalendarId: { in: visibleSubs.map((s) => s.id) },
        deletedAt: null,
        ...(input.userIds && input.userIds.length > 0 ? { createdById: { in: input.userIds } } : {}),
      },
      include: { overrides: true },
    });

    const events = eventRows.map((e) => ({
      ...e,
      startDate: e.startDate.toISOString().slice(0, 10),
      endDate: e.endDate ? e.endDate.toISOString().slice(0, 10) : null,
      seriesEndDate: e.seriesEndDate ? e.seriesEndDate.toISOString().slice(0, 10) : null,
      createdAt: e.createdAt.toISOString(),
      updatedAt: e.updatedAt.toISOString(),
      deletedAt: e.deletedAt?.toISOString() ?? null,
    }));
    const overrides = eventRows.flatMap((e) =>
      e.overrides.map((o) => ({
        ...o,
        occurrenceDate: o.occurrenceDate.toISOString().slice(0, 10),
        createdAt: o.createdAt.toISOString(),
        updatedAt: o.updatedAt.toISOString(),
        overridePayload: o.overridePayload as never,
      })),
    );

    const expanded = expandRecurringEvents({
      events,
      overrides,
      subCalendarsById: subById,
      from: input.from,
      to: input.to,
    });
    entries.push(...expanded);
  }

  // Sort flat list by date, then title.
  entries.sort((a, b) => {
    if (a.startDate !== b.startDate) return a.startDate < b.startDate ? -1 : 1;
    return a.title < b.title ? -1 : a.title > b.title ? 1 : 0;
  });

  // Build meta.
  const counts: Record<CalendarEntryKind, number> = {
    task: 0,
    project: 0,
    routine_run: 0,
    form_instance: 0,
    page: 0,
    calendar_event: 0,
  };
  for (const e of entries) counts[e.kind]++;

  const meta: CalendarRangeMeta = {
    counts,
    routineProjectionCapHit: rangeExceedsProjectionCap(fromDate, toDate),
    subCalendars: subCalendars
      .map((s) => ({
        id: s.id,
        name: s.name,
        color: s.color,
        scope: s.scope as SubCalendarScope,
        isVisible: !input.subCalendars || input.subCalendars.includes(s.id),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };

  return {
    from: input.from,
    to: input.to,
    workspaceTimezone: ws.timezone,
    entries,
    meta,
  };
}

// ---------------------------------------------------------------------------
// Source loaders
// ---------------------------------------------------------------------------

async function loadTasks(
  prisma: PrismaClient,
  access: ProjectAccess,
  input: QueryRangeInput,
  from: Date,
  to: Date,
  allowedProjectIds: ReadonlySet<string> | null,
  hiddenProjectIds: ReadonlySet<string> | null,
  bucketAllowedTaskIds: ReadonlySet<string> | null,
): Promise<Array<{ id: string; title: string; dueDate: Date | null; projectId: string; status: string; priority: string }>> {
  if (allowedProjectIds !== null && allowedProjectIds.size === 0) return [];
  if (bucketAllowedTaskIds !== null && bucketAllowedTaskIds.size === 0 && bucketHasNoOverlap(input, "TASK")) return [];

  // The projectId WHERE narrowing has to combine project-from-URL,
  // sub-calendar membership, and the projectIds multi-select. We build the
  // intersection in JS and apply as a single `in` filter.
  let projectIdFilter: string[] | null = null;
  const intersect = (a: string[], b: ReadonlySet<string>): string[] => a.filter((x) => b.has(x));
  if (input.projectId) projectIdFilter = [input.projectId];
  if (input.projectIds && input.projectIds.length > 0) {
    projectIdFilter = projectIdFilter
      ? intersect(projectIdFilter, new Set(input.projectIds))
      : input.projectIds.slice();
  }
  if (allowedProjectIds !== null) {
    projectIdFilter = projectIdFilter
      ? intersect(projectIdFilter, allowedProjectIds)
      : [...allowedProjectIds];
  }
  if (projectIdFilter !== null && projectIdFilter.length === 0) return [];

  const tasks = await prisma.task.findMany({
    where: taskWhere(access, { assigned: true }, {
      deletedAt: null,
      dueDate: { gte: from, lte: to },
      ...(projectIdFilter !== null
        ? { projectId: { in: projectIdFilter } }
        : hiddenProjectIds !== null && hiddenProjectIds.size > 0
        ? { projectId: { notIn: [...hiddenProjectIds] } }
        : {}),
      ...(input.userIds && input.userIds.length > 0 ? { assigneeId: { in: input.userIds } } : {}),
      ...(input.teamIds && input.teamIds.length > 0 ? { teamId: { in: input.teamIds } } : {}),
      ...(bucketAllowedTaskIds !== null ? { id: { in: [...bucketAllowedTaskIds] } } : {}),
    }),
    select: { id: true, title: true, dueDate: true, projectId: true, status: true, priority: true },
  });
  return tasks as Array<{ id: string; title: string; dueDate: Date | null; projectId: string; status: string; priority: string }>;
}

/** Bucket short-circuit helper — true when bucket filter is active but the
 * resolved allow-set for this entity type is empty AND there's no fallthrough
 * (i.e., no other axis would let through entities of this kind). */
function bucketHasNoOverlap(input: QueryRangeInput, _entityType: "TASK" | "PROJECT"): boolean {
  return !!input.bucketIds && input.bucketIds.length > 0;
}

type ProjectRow = {
  id: string;
  name: string;
  status: string;
  color: string | null;
  startDate: Date | null;
  endDate: Date | null;
  /** True when start/end were derived from MIN/MAX(task.dueDate) instead of explicit fields. */
  derived: boolean;
};

async function loadProjects(
  prisma: PrismaClient,
  access: ProjectAccess,
  input: QueryRangeInput,
  from: Date,
  to: Date,
  allowedProjectIds: ReadonlySet<string> | null,
  hiddenProjectIds: ReadonlySet<string> | null,
  bucketAllowedProjectIds: ReadonlySet<string> | null,
): Promise<ProjectRow[]> {
  if (allowedProjectIds !== null && allowedProjectIds.size === 0) return [];
  if (bucketAllowedProjectIds !== null && bucketAllowedProjectIds.size === 0) return [];

  // Same intersection pattern as loadTasks for the project-id axis.
  let idFilter: string[] | null = null;
  const intersect = (a: string[], b: ReadonlySet<string>): string[] => a.filter((x) => b.has(x));
  if (input.projectId) idFilter = [input.projectId];
  if (input.projectIds && input.projectIds.length > 0) {
    idFilter = idFilter ? intersect(idFilter, new Set(input.projectIds)) : input.projectIds.slice();
  }
  if (allowedProjectIds !== null) {
    idFilter = idFilter ? intersect(idFilter, allowedProjectIds) : [...allowedProjectIds];
  }
  if (bucketAllowedProjectIds !== null) {
    idFilter = idFilter ? intersect(idFilter, bucketAllowedProjectIds) : [...bucketAllowedProjectIds];
  }
  if (idFilter !== null && idFilter.length === 0) return [];

  const projects = await prisma.project.findMany({
    where: projectWhere(access, {
      ...(idFilter !== null
        ? { id: { in: idFilter } }
        : hiddenProjectIds !== null && hiddenProjectIds.size > 0
        ? { id: { notIn: [...hiddenProjectIds] } }
        : {}),
      ...(input.teamIds && input.teamIds.length > 0 ? { teamId: { in: input.teamIds } } : {}),
    }),
    select: {
      id: true,
      name: true,
      status: true,
      color: true,
      startDate: true,
      endDate: true,
    },
  });

  // Find which projects are missing both dates and need fallback.
  const needFallback = projects.filter((p) => p.startDate === null && p.endDate === null);
  let derivedById = new Map<string, { startDate: Date | null; endDate: Date | null }>();

  if (needFallback.length > 0) {
    // Aggregate task dueDate min/max per project. Single SQL query.
    const groups = await prisma.task.groupBy({
      by: ["projectId"],
      where: {
        projectId: { in: needFallback.map((p) => p.id) },
        deletedAt: null,
        dueDate: { not: null },
      },
      _min: { dueDate: true },
      _max: { dueDate: true },
    });
    for (const g of groups) {
      derivedById.set(g.projectId, { startDate: g._min.dueDate, endDate: g._max.dueDate });
    }
  }

  const out: ProjectRow[] = [];
  for (const p of projects) {
    let startDate = p.startDate;
    let endDate = p.endDate;
    let derived = false;
    if (startDate === null && endDate === null) {
      const d = derivedById.get(p.id);
      if (d && (d.startDate || d.endDate)) {
        startDate = d.startDate;
        endDate = d.endDate;
        derived = true;
      }
    }
    if (startDate === null && endDate === null) continue;

    // Filter to range overlap (only push project if its [start, end] intersects the visible window)
    const ps = startDate ?? endDate!;
    const pe = endDate ?? startDate!;
    if (pe.getTime() < from.getTime() || ps.getTime() > to.getTime()) continue;

    out.push({
      id: p.id,
      name: p.name,
      status: p.status,
      color: p.color,
      startDate,
      endDate,
      derived,
    });
  }
  return out;
}

type RoutineRunRow = {
  id: string;
  routineId: string;
  routineName: string;
  routineColor: string | null;
  scheduledAt: Date;
  projected: boolean;
  virtualId?: string;
  runHour: number | null;
  runMinute: number | null;
};

async function loadRoutineRuns(
  prisma: PrismaClient,
  input: QueryRangeInput,
  from: Date,
  to: Date,
  allowedRoutineIds: ReadonlySet<string> | null,
  hiddenRoutineIds: ReadonlySet<string> | null,
): Promise<RoutineRunRow[]> {
  if (allowedRoutineIds !== null && allowedRoutineIds.size === 0) return [];

  // Routine source supports user/team/bucket/project narrowing only weakly:
  // routines have a creator + workspace but no project, no team, no bucket.
  // If a non-applicable axis is the only filter, hide all routine runs.
  if ((input.bucketIds && input.bucketIds.length > 0)
      || (input.teamIds && input.teamIds.length > 0)
      || (input.projectIds && input.projectIds.length > 0)) {
    return [];
  }

  const routineFilter: Record<string, unknown> = {};
  if (allowedRoutineIds !== null) {
    routineFilter["id"] = { in: [...allowedRoutineIds] };
  } else if (hiddenRoutineIds !== null && hiddenRoutineIds.size > 0) {
    routineFilter["id"] = { notIn: [...hiddenRoutineIds] };
  }
  if (input.userIds && input.userIds.length > 0) {
    // Narrow to routines where the caller is a participant member of the
    // selected user set.
    routineFilter["creatorId"] = { in: input.userIds };
  }

  // Real materialised RoutineRun rows in the visible window.
  const realRuns = await prisma.routineRun.findMany({
    where: {
      deletedAt: null,
      scheduledAt: { gte: from, lte: to },
      routine: {
        workspaceId: input.workspaceId,
        deletedAt: null,
        ...routineFilter,
        ...(input.projectId ? { id: "__never__" } : {}), // routines aren't project-scoped in v1
      },
    },
    select: {
      id: true,
      scheduledAt: true,
      routineId: true,
      routine: { select: { id: true, name: true, color: true, runHour: true, runMinute: true } },
    },
  });
  if (input.projectId) return []; // routines aren't bound to projects

  const out: RoutineRunRow[] = realRuns.map((r) => ({
    id: r.id,
    routineId: r.routineId,
    routineName: r.routine.name,
    routineColor: r.routine.color,
    scheduledAt: r.scheduledAt,
    projected: false,
    runHour: r.routine.runHour,
    runMinute: r.routine.runMinute,
  }));

  // Project virtual runs for routines whose materialised runs don't reach the
  // upper bound of the visible window. Bounded at +12 months from now.
  const routines = await prisma.routine.findMany({
    where: { workspaceId: input.workspaceId, isActive: true, deletedAt: null, ...routineFilter },
    select: {
      id: true,
      name: true,
      color: true,
      isActive: true,
      frequency: true,
      interval: true,
      daysOfWeek: true,
      dayOfMonth: true,
      monthOfYear: true,
      startDate: true,
      endDate: true,
      runHour: true,
      runMinute: true,
    },
  });

  const realDatesByRoutine = new Map<string, Set<string>>();
  for (const r of realRuns) {
    const key = isoDate(r.scheduledAt);
    let s = realDatesByRoutine.get(r.routineId);
    if (!s) {
      s = new Set();
      realDatesByRoutine.set(r.routineId, s);
    }
    s.add(key);
  }

  for (const r of routines) {
    const projInput: RoutineForProjection = {
      id: r.id,
      name: r.name,
      color: r.color,
      isActive: r.isActive,
      frequency: r.frequency,
      interval: r.interval,
      daysOfWeek: r.daysOfWeek,
      dayOfMonth: r.dayOfMonth,
      monthOfYear: r.monthOfYear,
      startDate: r.startDate,
      endDate: r.endDate,
    };
    const projected = projectRoutineRuns(projInput, from, to);
    const realSet = realDatesByRoutine.get(r.id) ?? new Set();
    for (const p of projected) {
      if (realSet.has(isoDate(p.date))) continue;
      out.push({
        id: p.virtualId,
        virtualId: p.virtualId,
        routineId: p.routineId,
        routineName: p.routineName,
        routineColor: p.routineColor,
        scheduledAt: p.date,
        projected: true,
        runHour: r.runHour,
        runMinute: r.runMinute,
      });
    }
  }

  return out;
}

async function loadFormInstances(
  prisma: PrismaClient,
  access: ProjectAccess,
  input: QueryRangeInput,
  from: Date,
  to: Date,
  allowedInstanceIds: ReadonlySet<string> | null,
  hiddenInstanceIds: ReadonlySet<string> | null,
): Promise<Array<{ id: string; title: string; slaDeadline: Date; templateId: string }>> {
  if (input.projectId) return []; // form-process instances aren't project-scoped
  if (allowedInstanceIds !== null && allowedInstanceIds.size === 0) return [];
  // Bucket / team / project axes don't apply to form-process instances.
  // If any of those is the only filter the user has set, the instance source
  // is intentionally narrowed to "no instances" via this short-circuit so the
  // result feels coherent with the other axes.
  if ((input.bucketIds && input.bucketIds.length > 0)
      || (input.teamIds && input.teamIds.length > 0)
      || (input.projectIds && input.projectIds.length > 0)) {
    return [];
  }
  const instances = await prisma.formProcessInstance.findMany({
    where: {
      workspaceId: input.workspaceId,
      status: "ACTIVE",
      slaDeadline: { gte: from, lte: to, not: null },
      ...(allowedInstanceIds !== null
        ? { id: { in: [...allowedInstanceIds] } }
        : hiddenInstanceIds !== null && hiddenInstanceIds.size > 0
        ? { id: { notIn: [...hiddenInstanceIds] } }
        : {}),
      ...(input.userIds && input.userIds.length > 0 ? { triggeredById: { in: input.userIds } } : {}),
    },
    include: {
      template: { select: RUN_NAME_TEMPLATE },
      masterRecord: { select: { sourceEntityName: true } },
    },
  });
  return instances.map((i) => ({
    id: i.id,
    slaDeadline: i.slaDeadline!,
    templateId: i.templateId,
    title: nameOfRun([access], i, i.template.name),
  }));
}

async function loadPageSchedules(
  prisma: PrismaClient,
  access: ProjectAccess,
  input: QueryRangeInput,
  from: Date,
  to: Date,
): Promise<Array<{ id: string; name: string; nextRunAt: Date; templateId: string }>> {
  // Page schedules don't carry user / team / bucket dimensions, and they
  // already accept a single projectId via input.projectId. If the caller has
  // selected any of these multi-axis filters, drop page schedules so the
  // result feels coherent with the active filters.
  if ((input.bucketIds && input.bucketIds.length > 0)
      || (input.teamIds && input.teamIds.length > 0)
      || (input.userIds && input.userIds.length > 0)) {
    return [];
  }
  // Schedules can target a project — filter to those when projects are named.
  const targets = input.projectIds?.length ? input.projectIds : input.projectId ? [input.projectId] : null;
  const rows = await prisma.pageSchedule.findMany({
    where: {
      workspaceId: input.workspaceId,
      isActive: true,
      nextRunAt: { gte: from, lte: to, not: null },
      ...(targets === null ? {} : { targetProjectId: { in: targets } }),
      OR: [{ targetProjectId: null }, { targetProject: projectWhere(access) }],
    },
    select: { id: true, name: true, nextRunAt: true, templateId: true },
  });
  return rows.map((s) => ({ id: s.id, name: s.name, nextRunAt: s.nextRunAt!, templateId: s.templateId }));
}

async function loadSubCalendars(
  prisma: PrismaClient,
  input: QueryRangeInput,
): Promise<Array<{ id: string; name: string; color: string; scope: string; createdById: string }>> {
  const subs = await prisma.subCalendar.findMany({
    where: {
      workspaceId: input.workspaceId,
      deletedAt: null,
      isArchived: false,
    },
    select: { id: true, name: true, color: true, scope: true, createdById: true },
  });

  // Resolve caller grants for any TEAMS_AND_USERS rows in one batch.
  const restrictedIds = subs.filter((s) => s.scope === "TEAMS_AND_USERS").map((s) => s.id);
  const grantBySubId = new Map<string, "VIEW" | "EDIT" | null>();
  if (restrictedIds.length > 0) {
    const [accessRows, teamMemberships] = await Promise.all([
      prisma.subCalendarAccess.findMany({
        where: { subCalendarId: { in: restrictedIds } },
        select: { subCalendarId: true, userId: true, teamId: true, level: true },
      }),
      prisma.teamMember.findMany({
        where: { userId: input.callerUserId, team: { workspaceId: input.workspaceId } },
        select: { teamId: true },
      }),
    ]);
    const teamIds = teamMemberships.map((m) => m.teamId);
    const grouped = new Map<string, typeof accessRows>();
    for (const r of accessRows) {
      const arr = grouped.get(r.subCalendarId) ?? [];
      arr.push(r);
      grouped.set(r.subCalendarId, arr);
    }
    for (const id of restrictedIds) {
      grantBySubId.set(id, aggregateCallerGrant(input.callerUserId, teamIds, grouped.get(id) ?? []));
    }
  }

  return subs.filter((s) =>
    canViewSubCalendar(
      { userId: input.callerUserId, role: input.callerRole },
      { scope: s.scope as SubCalendarScope, createdById: s.createdById },
      grantBySubId.get(s.id) ?? null,
    ),
  );
}

// ---------------------------------------------------------------------------
// Date helpers
// ---------------------------------------------------------------------------

function parseDate(iso: string): Date {
  const [y, m, d] = iso.slice(0, 10).split("-").map((s) => parseInt(s, 10));
  if (y === undefined || m === undefined || d === undefined) {
    throw new Error(`master-calendar: invalid date '${iso}'`);
  }
  return new Date(Date.UTC(y, m - 1, d));
}

function isoDate(d: Date): string {
  const y = d.getUTCFullYear().toString().padStart(4, "0");
  const m = (d.getUTCMonth() + 1).toString().padStart(2, "0");
  const day = d.getUTCDate().toString().padStart(2, "0");
  return `${y}-${m}-${day}`;
}
