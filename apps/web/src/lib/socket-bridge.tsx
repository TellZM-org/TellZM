"use client";

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useSocketEvent } from "./socket";
import { useAccessMayHaveChanged } from "./useAccessMayHaveChanged";
import { useTaskStore } from "../stores/tasks.store";
import { useProjectStore } from "../stores/projects.store";
import { useWorkspaceStore } from "../stores/workspace.store";
import { qk } from "./queryKeys";
import { invalidateProjectTaskQueries, invalidateTaskListQueries } from "./invalidate-project-task-queries";
import { useSocketConnection } from "./useSocketConnection";
import { useReportSocketEvents } from "../hooks/useReportSocketEvents";
import { useWorkflowSocketEvents } from "../hooks/useWorkflowSocketEvents";
import { useSpaceSocketEvents } from "../hooks/useSpaceSocketEvents";

function SocketBridgeInner() {
  const queryClient = useQueryClient();
  const taskApply = useTaskStore((s) => s.applyServerEvent);
  const projectApply = useProjectStore((s) => s.applyServerEvent);
  const setPresence = useWorkspaceStore((s) => s.setPresence);
  const clearPresence = useWorkspaceStore((s) => s.clearPresence);
  const cleanStalePresence = useWorkspaceStore((s) => s.cleanStalePresence);

  // Task events
  useSocketEvent("task:created", (data) => {
    taskApply("task:created", data);
    const task = data["task"] as Record<string, unknown> | undefined;
    if (task) {
      const projectId = task["projectId"] as string;
      invalidateProjectTaskQueries(queryClient, projectId);
      const parentTaskId = task["parentTaskId"] as string | null | undefined;
      if (parentTaskId) {
        void queryClient.invalidateQueries({ queryKey: qk.task(parentTaskId) });
      }
    }
  });

  useSocketEvent("task:updated", (data) => {
    taskApply("task:updated", data);
    const taskId = data["taskId"] as string | undefined;
    if (taskId) {
      void queryClient.invalidateQueries({ queryKey: qk.task(taskId) });
      // Boards, lists and tables read these. Only the lists that show the task are read again.
      invalidateTaskListQueries(queryClient, taskId);
      // A watch or unwatch carries the new watcher ids (spec 080, T120): other viewers re-read the list.
      const changes = data["changes"] as Record<string, unknown> | undefined;
      if (changes && "commentEvent" in changes) {
        void queryClient.invalidateQueries({ queryKey: qk.taskComments(taskId) });
      }
      if (changes && "watcherIds" in changes) {
        void queryClient.invalidateQueries({ queryKey: qk.taskWatchers(taskId) });
      }
    }
  });

  useSocketEvent("task:deleted", (data) => {
    taskApply("task:deleted", data);
    const projectId = data["projectId"] as string | undefined;
    if (projectId) {
      invalidateProjectTaskQueries(queryClient, projectId);
    }
  });

  useSocketEvent("task:moved", (data) => {
    taskApply("task:moved", data);
    // All lists: the one it came into does not show it yet.
    void queryClient.invalidateQueries({ queryKey: ["tasks"] });
  });

  // The task went to another project (spec 086). Who sees that project gets `task:moved` as well.
  useSocketEvent("task:left", (data) => {
    taskApply("task:left", data);
    const taskId = data["taskId"];
    const projectId = data["projectId"];
    if (typeof taskId !== "string" || typeof projectId !== "string") return;
    void queryClient.invalidateQueries({ queryKey: qk.task(taskId) });
    invalidateTaskListQueries(queryClient, taskId);
    invalidateProjectTaskQueries(queryClient, projectId);
  });

  // Section events
  useSocketEvent("section:reordered", (data) => {
    const projectId = data["projectId"] as string | undefined;
    if (projectId) {
      invalidateProjectTaskQueries(queryClient, projectId);
    }
  });

  // A section created/renamed/deleted elsewhere: refresh the board's section
  // list so it appears/updates without a manual reload.
  useSocketEvent("section:created", (data) => {
    const projectId = data["projectId"] as string | undefined;
    if (projectId) invalidateProjectTaskQueries(queryClient, projectId);
  });
  useSocketEvent("section:updated", (data) => {
    const projectId = data["projectId"] as string | undefined;
    if (projectId) invalidateProjectTaskQueries(queryClient, projectId);
  });
  useSocketEvent("section:deleted", (data) => {
    const projectId = data["projectId"] as string | undefined;
    if (projectId) {
      invalidateProjectTaskQueries(queryClient, projectId);
    }
  });

  // Presence events
  useSocketEvent("presence:update", (data) => {
    const userId = data["userId"] as string;
    const view = data["view"] as string | null;

    if (view === null) {
      clearPresence(userId);
    } else {
      setPresence(userId, { view });
    }
  });

  // Project events
  useSocketEvent("project:created", (data) => {
    projectApply("project:created", data);
    void queryClient.invalidateQueries({ queryKey: ["projects"] });
  });

  useSocketEvent("project:updated", (data) => {
    projectApply("project:updated", data);
    void queryClient.invalidateQueries({ queryKey: ["projects"] });
  });

  useSocketEvent("project:deleted", (data) => {
    projectApply("project:deleted", data);
    void queryClient.invalidateQueries({ queryKey: ["projects"] });
  });

  // Workflow events
  useSocketEvent("workflow:run_completed", (payload) => {
    const { workflowId } = payload as { workflowId: string };
    void queryClient.invalidateQueries({ queryKey: ["workflow-runs", workflowId] });
    void queryClient.invalidateQueries({ queryKey: ["workflow", workflowId] });
  });
  // A workflow changed or was deleted (spec 080, T125): the detail, lists, approvals and usage read it again.
  useWorkflowSocketEvents();
  useSpaceSocketEvents();
  useReportSocketEvents();

  // Notification events
  useSocketEvent("notification:new", () => {
    void queryClient.invalidateQueries({ queryKey: ["notifications"] });
  });

  // Integration events
  useSocketEvent("integration:synced", (payload) => {
    const { integrationId } = payload as { integrationId: string };
    void queryClient.invalidateQueries({ queryKey: ["integrations"] });
  });

  // Master Calendar (feature 055) — invalidate any visible-range query for the
  // workspace whenever a sub-calendar or event changes. PERSONAL events arrive
  // only on the owner's user room (see calendar/socket-emit.ts), so other
  // tabs in other accounts never receive them — privacy is preserved at the
  // transport layer.
  useSocketEvent("subcalendar:created", (payload) => {
    const wsId = (payload as { workspaceId?: string }).workspaceId;
    if (!wsId) return;
    void queryClient.invalidateQueries({ queryKey: ["sub-calendars", wsId] });
    void queryClient.invalidateQueries({ queryKey: ["calendar", wsId] });
  });
  useSocketEvent("subcalendar:updated", (payload) => {
    const wsId = (payload as { workspaceId?: string }).workspaceId;
    if (!wsId) return;
    void queryClient.invalidateQueries({ queryKey: ["sub-calendars", wsId] });
    void queryClient.invalidateQueries({ queryKey: ["calendar", wsId] });
  });
  useSocketEvent("subcalendar:deleted", (payload) => {
    const wsId = (payload as { workspaceId?: string }).workspaceId;
    if (!wsId) return;
    void queryClient.invalidateQueries({ queryKey: ["sub-calendars", wsId] });
    void queryClient.invalidateQueries({ queryKey: ["calendar", wsId] });
  });
  useSocketEvent("calendar_event:created", (payload) => {
    const wsId = (payload as { workspaceId?: string }).workspaceId;
    const subId = (payload as { subCalendarId?: string }).subCalendarId;
    if (!wsId) return;
    void queryClient.invalidateQueries({ queryKey: ["calendar", wsId] });
    if (subId) void queryClient.invalidateQueries({ queryKey: ["calendar-events", subId] });
  });
  useSocketEvent("calendar_event:updated", (payload) => {
    const wsId = (payload as { workspaceId?: string }).workspaceId;
    const subId = (payload as { subCalendarId?: string }).subCalendarId;
    if (!wsId) return;
    void queryClient.invalidateQueries({ queryKey: ["calendar", wsId] });
    if (subId) void queryClient.invalidateQueries({ queryKey: ["calendar-events", subId] });
  });
  useSocketEvent("calendar_event:deleted", (payload) => {
    const wsId = (payload as { workspaceId?: string }).workspaceId;
    const subId = (payload as { subCalendarId?: string }).subCalendarId;
    if (!wsId) return;
    void queryClient.invalidateQueries({ queryKey: ["calendar", wsId] });
    if (subId) void queryClient.invalidateQueries({ queryKey: ["calendar-events", subId] });
  });

  // Composable Apps (feature 056) — workspace-scope events.
  // App + component + wire mutations refresh the app detail; instance events
  // refresh the instance list and (for pointer-populated) the per-instance page
  // so tabs auto-refill as the wire chain completes.
  useSocketEvent("app:created", (payload) => {
    const wsId = (payload as { workspaceId?: string }).workspaceId;
    if (!wsId) return;
    void queryClient.invalidateQueries({ queryKey: ["apps", wsId] });
  });
  useSocketEvent("app:updated", (payload) => {
    const wsId = (payload as { workspaceId?: string }).workspaceId;
    const app = (payload as { app?: { id?: string } }).app;
    if (!wsId) return;
    void queryClient.invalidateQueries({ queryKey: ["apps", wsId] });
    if (app?.id) void queryClient.invalidateQueries({ queryKey: ["app", app.id] });
  });
  useSocketEvent("app:deleted", (payload) => {
    const wsId = (payload as { workspaceId?: string }).workspaceId;
    const appId = (payload as { appId?: string }).appId;
    if (!wsId) return;
    void queryClient.invalidateQueries({ queryKey: ["apps", wsId] });
    if (appId) void queryClient.invalidateQueries({ queryKey: ["app", appId] });
  });
  for (const event of [
    "app_component:created",
    "app_component:updated",
    "app_component:deleted",
    "app_component:reordered",
    "app_wire:created",
    "app_wire:updated",
    "app_wire:deleted",
  ] as const) {
    useSocketEvent(event, (payload) => {
      const appId = (payload as { appId?: string }).appId;
      if (appId) void queryClient.invalidateQueries({ queryKey: ["app", appId] });
    });
  }
  useSocketEvent("app_instance:created", (payload) => {
    const appId = (payload as { appId?: string }).appId;
    if (appId) void queryClient.invalidateQueries({ queryKey: ["app-instances", appId] });
  });
  useSocketEvent("app_instance:updated", (payload) => {
    const appId = (payload as { appId?: string }).appId;
    const inst = (payload as { instance?: { id?: string } }).instance;
    if (appId) {
      void queryClient.invalidateQueries({ queryKey: ["app-instances", appId] });
      if (inst?.id) void queryClient.invalidateQueries({ queryKey: ["app-instance", appId, inst.id] });
    }
  });
  useSocketEvent("app_instance:deleted", (payload) => {
    const appId = (payload as { appId?: string }).appId;
    if (appId) void queryClient.invalidateQueries({ queryKey: ["app-instances", appId] });
  });
  useSocketEvent("app_instance:pointer_populated", (payload) => {
    const appId = (payload as { appId?: string }).appId;
    const instId = (payload as { instanceId?: string }).instanceId;
    if (appId && instId) {
      void queryClient.invalidateQueries({ queryKey: ["app-instance", appId, instId] });
      void queryClient.invalidateQueries({ queryKey: ["app-instances", appId] });
    }
  });

  useSocketEvent("formula:updated", (payload) => {
    const formulaId = (payload as { formulaId?: string }).formulaId;
    if (formulaId) {
      void queryClient.invalidateQueries({ queryKey: ["formulas", "detail", formulaId] });
      void queryClient.invalidateQueries({ queryKey: ["formulas", "run", formulaId] });
    }
  });

  // Pages (spec 079, R-D10): a page changed (a projection of its live document wrote it, or a block route did).
  // The page lists and the sidebar are read again; the open editor is not (it is live, or saves for itself).
  // `changes` stands for the page's own fields, such as its name or state: the editor does not bring those.
  useSocketEvent("page:updated", (payload) => {
    const pageId = payload["pageId"];
    if (typeof pageId !== "string") return;
    void queryClient.invalidateQueries({ queryKey: ["pages", "list"] });
    if (!payload["changes"]) return;
    void queryClient.invalidateQueries({ queryKey: ["pages", "detail", pageId] });
    void queryClient.invalidateQueries({ queryKey: ["breadcrumb-page", pageId] });
  });

  const readPageLists = () => void queryClient.invalidateQueries({ queryKey: ["pages", "list"] });
  useSocketEvent("page:created", readPageLists);
  useSocketEvent("page:deleted", readPageLists);
  // Another place, project or space. An open page shows them, and a sub-page takes over the project.
  const onPagePlace = () => {
    readPageLists();
    void queryClient.invalidateQueries({ queryKey: ["pages", "detail"] });
  };
  useSocketEvent("page:moved", onPagePlace);
  useSocketEvent("page:left", onPagePlace);

  // Stale presence cleanup every 60s
  useEffect(() => {
    const interval = setInterval(() => {
      cleanStalePresence(90000);
    }, 60000);
    return () => clearInterval(interval);
  }, [cleanStalePresence]);

  return null;
}

export function SocketBridge() {
  // Create the socket first; only mount the event handlers once it exists, so
  // useSocketEvent binds to a live getSocket() instead of null. Flag off → the
  // hook returns false, we render null, and behaviour is identical to today.
  const ready = useSocketConnection();
  const queryClient = useQueryClient();

  // What the person may see changed (spec 086), or events were missed: rights and everything on the screen are read
  // again, and what is not on the screen is forgotten, so that nothing of a closed project shows up from memory.
  // Asked here and not in the inner component, which goes away while the workspace changes.
  useAccessMayHaveChanged(() => {
    useTaskStore.setState({ tasks: {}, tasksBySection: {}, _pendingMoves: {} });
    useProjectStore.setState({ projects: {} });
    queryClient.removeQueries({ type: "inactive" });
    void queryClient.invalidateQueries();
  });

  // Only what the person may do changed (spec 088): the answers that hold it, and none of the data.
  useSocketEvent("access:changed", (change) => {
    if (change["only"] !== "rights") return;
    const workspaceId = change["workspaceId"];
    for (const holder of ["myCapabilities", "members", "projects"]) {
      void queryClient.invalidateQueries({ queryKey: [holder, workspaceId] });
    }
    // The start page says where tasks may be added, the bin what may be brought back.
    for (const holder of ["dashboard", "myDeletedItems", "workspaceDeletedItems"]) {
      void queryClient.invalidateQueries({ queryKey: [holder] });
    }
  });

  if (!ready) return null;
  return <SocketBridgeInner />;
}
