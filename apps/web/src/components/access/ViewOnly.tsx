"use client";

import { createContext, useContext } from "react";
import { useIsGuest } from "../../hooks/useWorkspace";

/**
 * Spec 086, FR-015: a guest views projects and tasks and changes nothing. The components of a project or a task ask
 * `useViewOnly` and leave out whatever would change it. This is for the screen alone: the server refuses in any case.
 */
const ViewOnlyContext = createContext(false);

export function ViewOnly({ workspaceId, children }: { workspaceId: string | undefined; children: React.ReactNode }) {
  return <ViewOnlyContext.Provider value={useIsGuest(workspaceId)}>{children}</ViewOnlyContext.Provider>;
}

export function useViewOnly(): boolean {
  return useContext(ViewOnlyContext);
}
