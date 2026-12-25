import { Prisma } from "@prisma/client";
import type { CompletedNodeEntry, NameTemplateConfig, NodeState, TransitionLogEntry } from "@axon/shared-types";
import { canOpen, projectWhere, type ProjectAccess } from "../project-access/index.js";

// A run makes projects, and its name can contain the name of the first one (`nameParts`). Here is what one person sees of
// that (spec 086): the run stays, a closed project in it is not named.

export type NamedRun = { nodeStates: Prisma.JsonValue; template: { name: string; nameParts: Prisma.JsonValue } };

/** What `NamedRun` needs of the template, for a query. */
export const RUN_NAME_TEMPLATE = { name: true, nameParts: true } as const;

/** Whether the stored name of the run contains the name of a project that is closed to this person. */
export function runNameIsClosed(access: ProjectAccess, run: NamedRun): boolean {
  const config = run.template.nameParts as NameTemplateConfig | null;
  if (access.all || !config?.parts?.some((part) => part.source === "project")) return false;
  const states = (Array.isArray(run.nodeStates) ? run.nodeStates : []) as NodeState[];
  const projectId = states.find((state) => state.spawnedProjectId)?.spawnedProjectId;
  return projectId !== undefined && !canOpen(access, { projectId });
}

/** The name of a run for one person: the template's name instead of one with a closed project in it. */
export function runName<T>(access: ProjectAccess, run: NamedRun, stored: T): T | string {
  return runNameIsClosed(access, run) ? run.template.name : stored;
}

/** The name of a run in a list over several workspaces, from the stored name of its record. */
export function nameOfRun(
  accesses: readonly ProjectAccess[],
  run: NamedRun & { workspaceId: string; masterRecord: { sourceEntityName: string | null } | null },
  unnamed: string,
): string {
  const access = accesses.find(({ workspaceId }) => workspaceId === run.workspaceId);
  return access ? runName(access, run, run.masterRecord?.sourceEntityName ?? unnamed) : run.template.name;
}

/**
 * The runs a search finds. With a closed project in its name a run is found by the name of its template only. The query
 * cannot tell which project of a run is the first one, so one closed project of several is enough.
 */
export function runSearch(access: ProjectAccess, term: string): Prisma.FormProcessInstanceWhereInput {
  const contains = { contains: term, mode: "insensitive" as const };
  const inText: Prisma.FormProcessInstanceWhereInput = { searchBlob: contains };
  if (access.all) return inText;
  const nameIsOpen: Prisma.FormProcessInstanceWhereInput = {
    OR: [
      { template: { nameParts: { equals: Prisma.AnyNull } } },
      { NOT: { template: { nameParts: { path: ["parts"], array_contains: [{ source: "project" }] } } } },
      { spawnedProjects: { every: projectWhere(access) } },
    ],
  };
  return { OR: [{ AND: [inText, nameIsOpen] }, { template: { OR: [{ name: contains }, { nameAr: contains }] } }] };
}

/** The results of the last actions are stored as text in the history; a project they made is named there. */
export function hideInResults(access: ProjectAccess, text: string): string {
  let results: unknown;
  try {
    results = JSON.parse(text);
  } catch {
    return text;
  }
  if (!Array.isArray(results)) return text;
  return JSON.stringify(
    results.map((result) => {
      const projectId: unknown = result?.data?.spawnedProjectId;
      return typeof projectId === "string" && !canOpen(access, { projectId }) ? { ...result, data: { closed: true } } : result;
    }),
  );
}

/** Stages and history of a run without the ids and names of closed projects. */
export function hideClosedProjects(
  access: ProjectAccess,
  run: { nodeStates: Prisma.JsonValue; completedNodes: Prisma.JsonValue; transitionLog: Prisma.JsonValue },
) {
  if (access.all) return run;
  const listOf = <T>(value: Prisma.JsonValue): T[] => (Array.isArray(value) ? value : []) as T[];
  const isClosed = (projectId: string) => !canOpen(access, { projectId });
  // A finished project stage has `project:<id>` in place of the id of a submission.
  const entry = <T extends { submissionId: string }>(item: T): T =>
    item.submissionId?.startsWith("project:") && isClosed(item.submissionId.slice("project:".length))
      ? { ...item, submissionId: "project:closed" }
      : item;
  return {
    nodeStates: listOf<NodeState>(run.nodeStates).map((state) => ({
      ...state,
      submissions: (state.submissions ?? []).map(entry),
      ...(state.spawnedProjectId && isClosed(state.spawnedProjectId) ? { spawnedProjectId: null, projectClosed: true } : {}),
    })),
    completedNodes: listOf<CompletedNodeEntry>(run.completedNodes).map(entry),
    transitionLog: listOf<TransitionLogEntry>(run.transitionLog).map((item) =>
      item.comment ? { ...item, comment: hideInResults(access, item.comment) } : item,
    ),
  };
}
