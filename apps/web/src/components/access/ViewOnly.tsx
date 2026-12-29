"use client";

import { createContext, useContext, useMemo } from "react";
import { ALL_ALLOWED, GUEST_REASON, useWorkRights, type TasksById, type WorkRights } from "../../hooks/useWorkRights";

/**
 * Who may change what is on the screen. This is for the screen alone: the server refuses in any case.
 *
 * `WorkAccess` stands around a project or a task and loads the rights once. The components inside ask:
 *   useViewOnly()        may this not be changed? For a guest nothing may (spec 086, FR-015); inside `<ViewOnly reason>`
 *                        the role does not reach the thing around (spec 088)
 *   useViewOnlyReason()  why
 *   useRights()          the rights themselves, for one task among many or for another question than changing
 *   useGuest()           comments and own time: everybody who sees the task, but no guest
 */
const RightsContext = createContext<WorkRights>(ALL_ALLOWED);
const ReasonContext = createContext<string | undefined>(undefined);

export function WorkAccess({ workspaceId, children }: { workspaceId: string | undefined; children: React.ReactNode }) {
  return <RightsContext.Provider value={useWorkRights(workspaceId)}>{children}</RightsContext.Provider>;
}

/** Inside, the rights know the loaded tasks: a subtask of a task assigned to me is mine to change. */
export function AmongTasks({ tasks, children }: { tasks: TasksById; children: React.ReactNode }) {
  const rights = useRights();
  const among = useMemo<WorkRights>(() => ({ ...rights, mayEditTask: (task) => rights.mayEditTask(task, tasks) }), [rights, tasks]);
  return <RightsContext.Provider value={among}>{children}</RightsContext.Provider>;
}

/** What stands inside is view only when there is a reason. */
export function ViewOnly({ reason, children }: { reason: string | undefined; children: React.ReactNode }) {
  return <ReasonContext.Provider value={reason}>{children}</ReasonContext.Provider>;
}

export function useRights(): WorkRights {
  return useContext(RightsContext);
}

export function useGuest(): boolean {
  return useRights().isGuest;
}

export function useViewOnlyReason(): string | undefined {
  const reason = useContext(ReasonContext);
  return useGuest() ? GUEST_REASON : reason;
}

export function useViewOnly(): boolean {
  return useViewOnlyReason() !== undefined;
}

/** A value or a switched-off control with the reason, for the pointer and for screen readers. Without a reason: as it is. */
export function Refused({ reason, className, children }: { reason: string | undefined; className?: string; children: React.ReactNode }) {
  if (reason === undefined) return <>{children}</>;
  return (
    <span title={reason} className={className}>
      {children}
      <span className="sr-only">{reason}</span>
    </span>
  );
}
