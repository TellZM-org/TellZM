export type TaskCreatedEvent = {
  task: Record<string, unknown>;
};

export type TaskUpdatedEvent = {
  taskId: string;
  changes: Record<string, unknown>;
};

export type TaskDeletedEvent = {
  taskId: string;
  projectId: string;
};

export type TaskMovedEvent = {
  taskId: string;
  fromSection: string | null;
  toSection: string | null;
  sortOrder: number;
};

/** `task:left` (spec 086): the task went to another project. Sent to the project it left, without any content. */
export type TaskLeftEvent = {
  taskId: string;
  projectId: string;
};

/** `access:changed` (spec 086): what the person may see changed. Sent to the person only; the client loads again. */
export type AccessChangedEvent = {
  workspaceId: string;
  /** No project opened or closed: only what the person may do can have changed (spec 088), so the data is not loaded again. */
  only?: "rights";
};

export type SectionReorderedEvent = {
  projectId: string;
  sections: { id: string; sortOrder: number }[];
};

export type SectionCreatedEvent = {
  projectId: string;
  sectionId: string;
};

export type SectionUpdatedEvent = {
  projectId: string;
  sectionId: string;
};

export type SectionDeletedEvent = {
  projectId: string;
  sectionId: string;
};

export type PresenceUpdateEvent = {
  userId: string;
  view: string | null;
};

export type PresencePingPayload = {
  view: string;
};

export type WorkflowRunCompletedEvent = {
  workflowId: string;
  runId: string;
  status: string;
};

/**
 * `workflow:updated` (spec 080, T125): a workflow changed or was deleted (header, rules, switch, owner, approval,
 * version restore, plan or owner-left pause). It names the workflow only; the client re-reads what it shows.
 */
export type WorkflowUpdatedEvent = {
  workflowId: string;
};

/**
 * `report:updated` (spec 084): saving of a report was turned on, changed, paused or turned off, or a snapshot was
 * saved. It goes to the whole workspace, so it never carries a figure; the client reads again with its own rights.
 */
export type ReportUpdatedEvent = {
  reportId: string;
};

/**
 * `space:comment_added` (spec 043): somebody commented on an entry of a space. It goes to the whole workspace and a
 * space can be closed to a part of it, so it never carries the comment; the client reads it again with its own rights.
 */
export type SpaceCommentAddedEvent = {
  spaceId: string;
  entryId: string;
};

export type NotificationNewEvent = {
  notification: Record<string, unknown>;
};

export type IntegrationSyncedEvent = {
  integrationId: string;
  summary: {
    recordsIn: number;
    recordsOut: number;
    errors: number;
  };
};

// Process Management (feature 031) socket events
export type TaskReopenedEvent = {
  taskId: string;
  reopenedAt: string;
  errorLogId: string | null;
};

export type ProcessTemplateCreatedEvent = {
  processTemplateId: string;
  projectId: string;
};

export type ProcessTemplateUpdatedEvent = {
  processTemplateId: string;
  changedFields?: string[];
};

export type ProcessGuidanceUpdatedEvent = {
  processTemplateId: string | null;
  taskId: string;
  changelogId: string | null;
  fieldsChanged: string[];
};

// Master Calendar (feature 055) socket event payloads.
// Routing rule: WORKSPACE-scope sub-calendar events go to `workspace:{id}` room;
// PERSONAL-scope events go to `user:{ownerId}` room only (defence-in-depth privacy).
export type SubCalendarCreatedEvent = {
  workspaceId: string;
  subCalendar: import("./calendar.js").SubCalendar;
};

export type SubCalendarUpdatedEvent = {
  workspaceId: string;
  subCalendar: import("./calendar.js").SubCalendar;
  changedFields: string[];
};

export type SubCalendarDeletedEvent = {
  workspaceId: string;
  subCalendarId: string;
  deletedAt: string;
};

export type SubCalendarScopeChangedEvent = {
  workspaceId: string;
  subCalendarId: string;
  oldScope: import("./calendar.js").SubCalendarScope;
  newScope: import("./calendar.js").SubCalendarScope;
  byUserId: string;
  at: string;
};

export type CalendarEventCreatedEvent = {
  workspaceId: string;
  subCalendarId: string;
  event: import("./calendar.js").CalendarEvent;
};

export type CalendarEventUpdatedEvent = {
  workspaceId: string;
  subCalendarId: string;
  event: import("./calendar.js").CalendarEvent;
  result: "all" | "split" | "override";
  override?: import("./calendar.js").CalendarEventOverride;
  newEvent?: import("./calendar.js").CalendarEvent;
  changedFields: string[];
};

export type CalendarEventDeletedEvent = {
  workspaceId: string;
  subCalendarId: string;
  eventId: string;
  result: "all" | "clipped" | "suppressed";
  occurrenceDate?: string;
  seriesEndDate?: string;
};

// Composable Apps (feature 056) socket event payloads.
// All app events broadcast to `workspace:{workspaceId}` room
// (workspace-scope per research decision 8 — no per-app rooms in v1).
/** Events of apps go to the whole workspace, so they name things by id only: a name can be that of a closed project. */
export type AppCreatedEvent = {
  workspaceId: string;
  app: { id: string };
};

export type AppUpdatedEvent = {
  workspaceId: string;
  app: { id: string };
  changedFields: string[];
};

export type AppDeletedEvent = {
  workspaceId: string;
  appId: string;
  deletedAt: string;
};

export type AppComponentCreatedEvent = {
  workspaceId: string;
  appId: string;
  component: { id: string };
};

export type AppComponentUpdatedEvent = {
  workspaceId: string;
  appId: string;
  component: { id: string };
  changedFields: string[];
};

export type AppComponentDeletedEvent = {
  workspaceId: string;
  appId: string;
  componentId: string;
};

export type AppComponentReorderedEvent = {
  workspaceId: string;
  appId: string;
  order: Array<{ id: string; sortOrder: number }>;
};

export type AppWireCreatedEvent = {
  workspaceId: string;
  appId: string;
  wire: { id: string };
};

export type AppWireUpdatedEvent = {
  workspaceId: string;
  appId: string;
  wire: { id: string };
  changedFields: string[];
};

export type AppWireDeletedEvent = {
  workspaceId: string;
  appId: string;
  wireId: string;
};

export type AppInstanceCreatedEvent = {
  workspaceId: string;
  appId: string;
  instance: { id: string };
};

export type AppInstanceUpdatedEvent = {
  workspaceId: string;
  appId: string;
  instance: { id: string };
  changedFields: string[];
};

export type AppInstanceDeletedEvent = {
  workspaceId: string;
  appId: string;
  instanceId: string;
};

/** Fires every time the wire-engine writes a primitive id back to a pointer
 *  field on an instance. Drives live-updating tabs on the per-instance page. */
export type AppInstancePointerPopulatedEvent = {
  workspaceId: string;
  appId: string;
  instanceId: string;
  field: "formSubmissionId" | "projectId" | "processInstanceId" | "calendarEventIds" | "pageId";
};

// Entity Version History (feature: version-history) socket events
export type SnapshotCreatedEvent = {
  entityType: import("./snapshots.js").EntityKind;
  entityId: string;
  snapshotId: string;
  source: import("./snapshots.js").SnapshotSource;
  authorId: string | null;
};

export type SnapshotRestoredEvent = {
  entityType: import("./snapshots.js").EntityKind;
  entityId: string;
  snapshotId: string;
};

export type SnapshotPinnedEvent = {
  snapshotId: string;
  isPinned: boolean;
};

export type SnapshotUpdatedEvent = {
  snapshotId: string;
};

export type SnapshotDeletedEvent = {
  snapshotId: string;
};

// Jinja formulas (feature 074) — workspace-scoped embed refresh
export type FormulaUpdatedEvent = {
  formulaId: string;
  workspaceId: string;
};

// Billing & Plans (feature 075) socket events
export type BillingUpdatedEvent = {
  companyId: string;
  planKey: string;
  // The same values as BillingState in ./billing.ts (this file imports nothing).
  billingState: "OK" | "GRACE" | "CANCELLING" | "RESTRICTED";
};

// Pages (spec 079) — the live, co-edited document of a page.
/**
 * After any change to a page, to the people of its project, or to the workspace when it has none; carries no content.
 * `changes` only on a change of its own fields: their names.
 */
export type PageUpdatedEvent = {
  pageId: string;
  changes?: string[];
};

/** To the page room: another editor's Yjs update (binary), never echoed to its sender. */
export type PageDocUpdateEvent = {
  pageId: string;
  update: Uint8Array;
  /**
   * Only on an update the server made: the ids of the blocks it replaced (deleted and inserted again under the same
   * id with other content), spec 079 T084. A client never puts its own text back into those; a block moved the same
   * way is not listed.
   */
  replaced?: string[];
};

/** To the page room: another participant's awareness (cursor, name, colour), never stored. */
export type PageAwarenessEvent = {
  pageId: string;
  update: Uint8Array;
};

/** To the page room: the document was rebuilt from the rows; discard the local copy and join again. */
export type PageResetEvent = {
  pageId: string;
  epoch: string;
  reason: "restore" | "upgrade" | "external";
  /**
   * The document being replaced held changes no row did (spec 079, fix round 2 of phases 10-11, R1): `version` they
   * are all in the page's version history; `partial` some could not be kept; `lost` none could. Absent: nothing was
   * dropped.
   */
  dropped?: "version" | "partial" | "lost";
};

/** To the sockets whose cursor is in a block that a write that is not the editor replaced, deleted or moved. */
export type PageNoticeEvent = {
  pageId: string;
  blockId: string;
  kind: "replaced" | "deleted" | "moved";
  actorName: string;
};

/** To one socket: its access to the page changed. `canView: false` means it was removed from the room. */
export type PageAccessEvent = {
  pageId: string;
  canEdit: boolean;
  canView?: false;
};

/**
 * Answers of the page room (spec 079). A refusal to join that is about access is the bare
 * `{ ok: false }`, the same for a missing page, a deleted one, another workspace's and no access.
 */
/**
 * `inc` names the server's in-memory document; `applied` counts the updates it has applied, `saved` those a
 * committed `PageCollabState` write holds (spec 079, fix round 1 of phases 10-11, C1). A tab's change is
 * durable once `saved` (or a `page:saved` of the same `inc`) reaches the number its update was acknowledged with.
 */
export type PageJoinAck =
  | {
      ok: true;
      canEdit: boolean;
      epoch: string;
      version: number;
      state: Uint8Array;
      inc: string;
      applied: number;
      saved: number;
      /**
       * Spec 079 T084: this person's previous connection to the page was cut by the transport for a packet over
       * `MAX_SOCKET_PACKET_BYTES`, which no handler saw and so could not answer. A tab that had an update in flight
       * when its connection went takes it as refused `too_large` instead of sending it again. Told once per cut.
       */
      cut?: true;
    }
  | { ok: false; reason?: "invalid" | "limit" | "full" | "rate_limited"; retry?: true };

/**
 * The largest `page:update` the page room takes (spec 079): a larger one is answered `too_large`. A client sends
 * none larger (T084): a local change over it is taken back on its screen and the person is told, and what it sends
 * in one go (a batch, what it owes after a reconnect) is cut into parts under it.
 */
export const LIVE_UPDATE_MAX_BYTES = 1024 * 1024;

/**
 * The largest request body the API takes (its Fastify `bodyLimit`), and so the largest `PUT /pages/:pageId/document`:
 * 5 MiB. A page editor saving over REST refuses a paste that would make the page's body larger (T084).
 */
export const PAGE_DOCUMENT_BODY_MAX_BYTES = 5 * 1024 * 1024;

/** `{ok:true}`: applied in memory and sent to the others; durable once `page:saved` of `inc` names `n` or more. */
export type PageUpdateAck =
  | { ok: true; inc: string; n: number }
  | { ok: false; reason: "invalid" | "forbidden" | "too_large" | "epoch" | "rate_limited" };

/** Server -> room after each committed state write: every update of `inc` numbered `upTo` or less is durable. */
export type PageSavedEvent = { pageId: string; inc: string; upTo: number };

/** `page:status {pageId}` -> what of the page's live document is durable (no database). */
export type PageStatusAck =
  | { ok: true; epoch: string; inc: string; applied: number; saved: number }
  | { ok: false; reason?: "invalid" | "rate_limited" };

export type SocketEvent =
  | { type: "task:created"; payload: TaskCreatedEvent }
  | { type: "task:updated"; payload: TaskUpdatedEvent }
  | { type: "task:deleted"; payload: TaskDeletedEvent }
  | { type: "task:moved"; payload: TaskMovedEvent }
  | { type: "task:left"; payload: TaskLeftEvent }
  | { type: "access:changed"; payload: AccessChangedEvent }
  | { type: "task:reopened"; payload: TaskReopenedEvent }
  | { type: "section:reordered"; payload: SectionReorderedEvent }
  | { type: "section:created"; payload: SectionCreatedEvent }
  | { type: "section:updated"; payload: SectionUpdatedEvent }
  | { type: "section:deleted"; payload: SectionDeletedEvent }
  | { type: "presence:update"; payload: PresenceUpdateEvent }
  | { type: "workflow:run_completed"; payload: WorkflowRunCompletedEvent }
  | { type: "workflow:updated"; payload: WorkflowUpdatedEvent }
  | { type: "report:updated"; payload: ReportUpdatedEvent }
  | { type: "space:comment_added"; payload: SpaceCommentAddedEvent }
  | { type: "notification:new"; payload: NotificationNewEvent }
  | { type: "integration:synced"; payload: IntegrationSyncedEvent }
  | { type: "process:template_created"; payload: ProcessTemplateCreatedEvent }
  | { type: "process:template_updated"; payload: ProcessTemplateUpdatedEvent }
  | { type: "process:guidance_updated"; payload: ProcessGuidanceUpdatedEvent }
  | { type: "subcalendar:created"; payload: SubCalendarCreatedEvent }
  | { type: "subcalendar:updated"; payload: SubCalendarUpdatedEvent }
  | { type: "subcalendar:deleted"; payload: SubCalendarDeletedEvent }
  | { type: "subcalendar:scope_changed"; payload: SubCalendarScopeChangedEvent }
  | { type: "calendar_event:created"; payload: CalendarEventCreatedEvent }
  | { type: "calendar_event:updated"; payload: CalendarEventUpdatedEvent }
  | { type: "calendar_event:deleted"; payload: CalendarEventDeletedEvent }
  | { type: "app:created"; payload: AppCreatedEvent }
  | { type: "app:updated"; payload: AppUpdatedEvent }
  | { type: "app:deleted"; payload: AppDeletedEvent }
  | { type: "app_component:created"; payload: AppComponentCreatedEvent }
  | { type: "app_component:updated"; payload: AppComponentUpdatedEvent }
  | { type: "app_component:deleted"; payload: AppComponentDeletedEvent }
  | { type: "app_component:reordered"; payload: AppComponentReorderedEvent }
  | { type: "app_wire:created"; payload: AppWireCreatedEvent }
  | { type: "app_wire:updated"; payload: AppWireUpdatedEvent }
  | { type: "app_wire:deleted"; payload: AppWireDeletedEvent }
  | { type: "app_instance:created"; payload: AppInstanceCreatedEvent }
  | { type: "app_instance:updated"; payload: AppInstanceUpdatedEvent }
  | { type: "app_instance:deleted"; payload: AppInstanceDeletedEvent }
  | { type: "app_instance:pointer_populated"; payload: AppInstancePointerPopulatedEvent }
  | { type: "snapshot:created"; payload: SnapshotCreatedEvent }
  | { type: "snapshot:restored"; payload: SnapshotRestoredEvent }
  | { type: "snapshot:pinned"; payload: SnapshotPinnedEvent }
  | { type: "snapshot:updated"; payload: SnapshotUpdatedEvent }
  | { type: "snapshot:deleted"; payload: SnapshotDeletedEvent }
  | { type: "formula:updated"; payload: FormulaUpdatedEvent }
  | { type: "billing:updated"; payload: BillingUpdatedEvent }
  | { type: "page:updated"; payload: PageUpdatedEvent }
  | { type: "page:update"; payload: PageDocUpdateEvent }
  | { type: "page:awareness"; payload: PageAwarenessEvent }
  | { type: "page:reset"; payload: PageResetEvent }
  | { type: "page:notice"; payload: PageNoticeEvent }
  | { type: "page:access"; payload: PageAccessEvent };
