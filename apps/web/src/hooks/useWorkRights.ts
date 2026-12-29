"use client";

import { useMemo } from "react";
import { mayWork, reachesAll, refusalText, workScopesOf, type WorkPerson, type WorkRight } from "@axon/shared-types";
import { useMyCapabilities, type CapabilitiesResponse } from "./useCapabilities";
import { useMe } from "./useWorkspace";

/**
 * May I change this task, project or section? The answer of the server before it is asked (spec 088): the rule is the
 * shared `mayWork`, the facts come once with my rights. What the screen does not know (the rights are still loading, the
 * maker is not in the answer) counts as allowed: the server decides, and its refusal is shown.
 */
export type Verdict = { allowed: boolean; /** Why not, in the words of the server. */ reason?: string };

/** Whose a task is. What a screen leaves out is unknown, not nobody's. */
export type TaskOwners = {
  creatorId?: string | null;
  assigneeId?: string | null;
  parentTaskId?: string | null;
  /** The assignees of all tasks above; `getTask` tells them. */
  aboveAssigneeIds?: readonly string[];
};

/** The tasks a screen has loaded, to find those above one. */
export type TasksById = ReadonlyMap<string, TaskOwners>;

export type WorkRights = {
  isGuest: boolean;
  mayCreateTask: Verdict;
  mayEditTask: (task: TaskOwners, among?: TasksById) => Verdict;
  mayDeleteTask: (task: TaskOwners) => Verdict;
  mayEditProject: (projectId: string) => Verdict;
  mayDeleteProject: (projectId: string) => Verdict;
  mayManageSections: (projectId: string) => Verdict;
  /** Choosing several tasks makes sense when at least some of them can be changed or deleted. */
  mayChooseTasks: boolean;
};

const YES: Verdict = { allowed: true };
const always = () => YES;
export const GUEST_REASON = "Guests can view projects and tasks, not change them.";

/** Before the rights are known, and outside of a workspace. */
export const ALL_ALLOWED: WorkRights = {
  isGuest: false,
  mayCreateTask: YES,
  mayEditTask: always,
  mayDeleteTask: always,
  mayEditProject: always,
  mayDeleteProject: always,
  mayManageSections: always,
  mayChooseTasks: true,
};

const GUEST_NO: Verdict = { allowed: false, reason: GUEST_REASON };
const never = () => GUEST_NO;
const GUEST_RIGHTS: WorkRights = {
  isGuest: true,
  mayCreateTask: GUEST_NO,
  mayEditTask: never,
  mayDeleteTask: never,
  mayEditProject: never,
  mayDeleteProject: never,
  mayManageSections: never,
  mayChooseTasks: false,
};

/** One change of several things: off only when none of them may be changed. The server leaves out the others. */
export function anyAllowed(verdicts: readonly Verdict[]): Verdict {
  return verdicts.find((one) => one.allowed) ?? verdicts[0] ?? YES;
}

/** Undefined when a task above is not loaded, so that nobody knows whose it is. */
function assigneesAbove(task: TaskOwners, among: TasksById | undefined): readonly string[] | undefined {
  if (task.aboveAssigneeIds !== undefined) return task.aboveAssigneeIds;
  const found: string[] = [];
  const seen = new Set<string>();
  let above = task.parentTaskId;
  while (above) {
    const parent = seen.has(above) ? undefined : among?.get(above);
    if (parent === undefined || parent.assigneeId === undefined) return undefined;
    seen.add(above);
    if (parent.assigneeId !== null) found.push(parent.assigneeId);
    above = parent.parentTaskId;
  }
  return above === undefined ? undefined : found;
}

export function workRightsOf(answer: CapabilitiesResponse | undefined, myId: string | undefined): WorkRights {
  if (answer?.isGuest) return GUEST_RIGHTS;
  if (!answer?.capabilities) return ALL_ALLOWED;
  const person: WorkPerson = {
    userId: myId ?? "",
    // The server gives an owner every right.
    isWorkspaceOwner: false,
    scopes: workScopesOf(answer.capabilities),
    teammates: new Set(answer.teammateIds),
  };
  const mine = new Set(answer.myProjectIds);
  const ofTeam = new Set(answer.teamProjectIds);

  /** `belongsTo` is undefined where the screen does not know whose it is. */
  const ask = (right: WorkRight): ((belongsTo: () => Iterable<string | null> | undefined) => Verdict) => {
    if (reachesAll(person, right)) return always;
    const scope = person.scopes[right];
    const no: Verdict = { allowed: false, reason: refusalText(right, scope) };
    if (scope === "none") return () => no;
    if (myId === undefined) return always;
    return (belongsTo) => {
      const people = belongsTo();
      return people === undefined || mayWork(person, right, people) ? YES : no;
    };
  };

  const ofProject = (right: WorkRight) => {
    const verdict = ask(right);
    return (projectId: string) =>
      verdict(() => (mine.has(projectId) ? [person.userId] : ofTeam.has(projectId) ? person.teammates : []));
  };
  const edit = ask("edit_tasks");
  const remove = ask("delete_tasks");
  return {
    isGuest: false,
    mayCreateTask: ask("create_tasks")(() => []),
    mayEditTask: (task, among) =>
      edit(() => {
        const direct = [task.creatorId, task.assigneeId].filter((id) => id !== undefined);
        if (mayWork(person, "edit_tasks", direct)) return direct;
        const above = assigneesAbove(task, among);
        return direct.length < 2 || above === undefined ? undefined : [...direct, ...above];
      }),
    mayDeleteTask: (task) => remove(() => (task.creatorId === undefined ? undefined : [task.creatorId])),
    mayEditProject: ofProject("edit_projects"),
    mayDeleteProject: ofProject("delete_projects"),
    mayManageSections: ofProject("manage_sections"),
    mayChooseTasks: person.scopes.edit_tasks !== "none" || person.scopes.delete_tasks !== "none",
  };
}

/**
 * Once per screen and not per row: a row takes the result (`useRights`). It and its functions stay the same until the
 * answer changes, so memoised rows stay still.
 */
export function useWorkRights(workspaceId: string | undefined): WorkRights {
  const { data: answer } = useMyCapabilities(workspaceId);
  const { data: me } = useMe();
  const myId = me?.id;
  return useMemo(() => workRightsOf(answer, myId), [answer, myId]);
}
