/**
 * One example call for every request and every assistant tool (spec 086, FR-020), in the workspace of
 * closed-project-example-world.ts. Used by the closed-project.*.test.ts files that call everything.
 *
 * The ids in an address come from `PATH`, by their name in the route. A request that needs more (a body, a query,
 * another id) has a line in `REQUESTS`; the arguments of tools come from `ARGUMENTS`, by name, and from `TOOL_CALLS`.
 */
import type { ToolDefinition } from "../../services/mcp/tools/types.js";
import type { Person, Request } from "./closed-project-app.js";
import { SAVED_DAY, type ExampleWorld, type Things } from "./closed-project-example-world.js";
import { NAMING_REQUESTS, NAMING_TOOLS, STAYING_REQUESTS, STAYING_TOOLS } from "./closed-project-names.js";

// ─── Requests ────────────────────────────────────────────────────────────────

type Asked = ExampleWorld & { me: Person };
type Ids = Record<string, unknown>;

/**
 * The id for a name in an address, or for an argument of a tool. Most names are those of the world. A name that means
 * something else in one part of the API has a line for the start of the address.
 */
const IDS: Record<string, (t: Things, w: Asked) => Ids> = {
  "": (t, w) => ({
    ...w, ...t, userId: w.olaf.id, attachmentId: t.fileId, entryId: t.timeId, whiteboardId: t.boardId, companyId: w.company.id, workspaceSlug: w.workspace.slug,
    companySlug: w.company.slug, roleId: w.lena.roleId, canonicalBlockId: t.blockId, permissionId: t.shareId, subCalendarId: w.calendarId,
  }),
  "/workspaces/:id": (_t, w) => ({ id: w.workspaceId }),
  "/workspaces/:workspaceId/templates/:templateId/": (t) => ({ templateId: t.runTemplateId }),
  "/workspaces/:workspaceId/form-process-instances/": (t) => ({ instanceId: t.processRunId }),
  "/pages/": (t) => ({ commentId: t.pageCommentId, submissionId: t.answerId }),
  "/form-process-instances/": (t) => ({ instanceId: t.processRunId }),
  "/process-review-documents/": (t) => ({ instanceId: t.processRunId }),
  "/form-process-templates/": (t) => ({ templateId: t.runTemplateId }),
  "/process-templates/": (t) => ({ id: t.processId }),
  "/process-checklists/": (_t, w) => ({ templateId: w.checklistId }),
  "/process-checklist-runs/": (_t, w) => ({ runId: w.checklistRunId }),
  "/workflow-runs/": (t) => ({ runId: t.workflowRunId }),
  "/templates/": (_t, w) => ({ templateId: w.planId }),
  "/app-templates/": (_t, w) => ({ templateId: w.appTemplateId }),
  "/exports/": (_t, w) => ({ jobId: w.exportId }),
  "/base-views/": (_t, w) => ({ viewId: w.tableViewId }),
  "/v/": (_t, w) => ({ token: w.viewToken }),
  "/forms/views/": (_t, w) => ({ token: w.formViewToken, fieldId: w.linkFieldId }),
  "/forms/public/": (_t, w) => ({ token: w.formToken }),
  "/data-apis/": (_t, w) => ({ token: w.dataApiToken }),
  "/data-table-apis/": (_t, w) => ({ id: w.dataApiId }),
  "/formulas/": (_t, w) => ({ id: w.formulaId }),
  "/spaces/": (_t, w) => ({ entryId: w.recordId }),
  "/whiteboards/:id": (t) => ({ id: t.boardId }),
  "/whiteboard-folders/": (_t, w) => ({ id: w.folderId }),
  "/diagram-folders/": (_t, w) => ({ id: w.diagramFolderId }),
  "/assistant-connections/": (_t, w) => ({ id: Object.entries(w.connections).find(([name]) => w.me.id === w[name as "olaf"].id)![1] }),
  "/published-pages/": (t) => ({ id: t.publicationId }),
  "/admin/": () => ({ id: NOBODYS, key: NOBODYS, eventId: NOBODYS }),
};

export type Example = {
  /** Other values for names in the address. */
  path?: Record<string, string>;
  query?: Record<string, string | undefined>;
  body?: object;
  /** Sends a small file. */
  file?: true;
  /** The answer for the owner, where the example cannot succeed in a test. */
  refusal?: string;
  /** Puts these things together with the open project. That is wrong unless they are of that project. */
  mixed?: true;
};
export type MakeExample = (t: Things, w: Asked) => Example | Example[];

const text = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "New" }] }] };
const NOBODYS = "nobodys";
/** Refused at once, without a connection to anywhere. */
const NO_ADDRESS = "http://127.0.0.1/none.txt";

export const REQUESTS: Record<string, MakeExample> = {
  // Projects and their parts
  "PATCH /projects/:projectId": () => ({ body: { name: "New" } }),
  "PATCH /projects/:projectId/document": () => ({ body: { sections: [{ key: "scope", title: "Scope", content: "New" }] } }),
  "POST /projects/:projectId/members": (_t, w) => ({ body: { userId: w.nils.id } }),
  "PATCH /projects/:projectId/members/:memberId": () => ({ body: { role: "ADMIN" } }),
  "POST /projects/:projectId/custom-fields": () => ({ body: { name: "New", type: "TEXT" } }),
  "POST /projects/:projectId/custom-fields/reorder": (t) => ({ body: { fields: [{ id: t.fieldId, sortOrder: 1 }] } }),
  "PATCH /custom-fields/:fieldId": () => ({ body: { name: "New" } }),
  "PATCH /custom-fields/:fieldId/values": (t) => ({ body: { values: [{ taskId: t.taskId, value: "New" }] } }),
  "POST /projects/:projectId/sections": () => ({ body: { name: "New" } }),
  "POST /projects/:projectId/sections/reorder": (t) => ({ body: { sections: [{ id: t.sectionId, sortOrder: 1 }] } }),
  "PATCH /sections/:sectionId": () => ({ body: { name: "New" } }),
  "POST /projects/:projectId/tasks/reorder": (t) => ({ body: { items: [{ id: t.taskId, parentTaskId: null }] } }),
  "POST /projects/:projectId/views": () => ({ body: { name: "New", type: "LIST" } }),
  "PATCH /projects/:projectId/views/:viewId": () => ({ body: { name: "New" } }),
  "PUT /views/:viewId/columns": () => ({ body: { columns: [{ key: "title", visible: true }] } }),
  "PUT /views/:viewId/columns/default": () => ({ body: { columns: [{ key: "title", visible: true }] } }),

  // Tasks and what belongs to them
  "PATCH /tasks/:taskId": () => ({ body: { title: "New" } }),
  "POST /tasks/:taskId/move": () => ({ body: { sortOrder: 1 } }),
  "PUT /tasks/:taskId/guidance": () => ({ body: { quickNotes: text } }),
  "POST /tasks/:taskId/links": (t) => ({ body: { targetTaskId: t.childId, linkType: "RELATED" } }),
  "POST /tasks/:taskId/checklist": () => ({ body: { title: "New" } }),
  "PATCH /tasks/:taskId/checklist/:itemId": () => ({ body: { title: "New" } }),
  "POST /tasks/:taskId/checklist/:itemId/flag": () => ({ body: { reason: "New" } }),
  "POST /tasks/:taskId/checklist/reorder": (t) => ({ body: { items: [{ id: t.itemId, sortOrder: 1 }] } }),
  "POST /tasks/:taskId/comments": () => ({ body: { body: text } }),
  "PATCH /tasks/:taskId/comments/:commentId": () => ({ body: { body: text } }),
  "POST /tasks/:taskId/watchers": (_t, w) => ({ body: { userId: w.tarek.id } }),
  "PATCH /tasks/:taskId/custom-fields/:fieldId": () => ({ body: { value: "New" } }),
  "POST /tasks/:taskId/recurring": () => ({ body: { frequency: "DAILY", interval: 1, startDate: "2027-01-01T00:00:00.000Z", timezone: "UTC" } }),
  "PATCH /tasks/:taskId/recurring": (t) => ({ path: { taskId: t.secondId }, body: { interval: 2 } }),
  "DELETE /tasks/:taskId/recurring": (t) => ({ path: { taskId: t.secondId } }),
  "POST /tasks/:taskId/recurring/pause": (t) => ({ path: { taskId: t.secondId } }),
  "POST /tasks/:taskId/recurring/resume": (t) => ({ path: { taskId: t.secondId } }),
  "POST /tasks/:taskId/time-entries": () => ({ body: { duration: 5 } }),
  "POST /tasks/:taskId/reopen": (t) => ({ path: { taskId: t.doneId } }),
  "POST /tasks/:taskId/attachments": () => ({ file: true }),
  "POST /tasks/:taskId/attachments/from-url": () => ({ body: { sourceUrl: NO_ADDRESS }, refusal: "FETCH_FAILED" }),
  "POST /comments/:commentId/attachments": () => ({ file: true }),
  "POST /comments/:commentId/attachments/from-url": () => ({ body: { sourceUrl: NO_ADDRESS }, refusal: "FETCH_FAILED" }),

  // Overviews
  "GET /dashboard": (_t, w) => ({ query: { workspaceId: w.workspaceId } }),
  "GET /dashboard/tasks": (_t, w) => ({ query: { workspaceId: w.workspaceId } }),
  "GET /my-work": (_t, w) => ({ query: { workspaceId: w.workspaceId } }),
  "GET /workspaces/:workspaceId/tasks": (t) => [{}, { query: { projectId: t.projectId } }],
  "GET /workspaces/:workspaceId/all-work": (t) => [{}, { query: { projectIds: t.projectId } }],
  "GET /workspaces/:workspaceId/calendar/range": (t, w) =>
    [{}, { projectIds: t.projectId }, { projectId: t.projectId }, { subCalendars: w.calendarId }].map((query) => ({ query: { from: "2027-03-01", to: "2027-03-31", ...query } })),
  "GET /calendar/memberships/:entityType/:entityId": (t) => ({ path: { entityType: "PROJECT", entityId: t.projectId } }),
  "GET /buckets/grouped": (_t, w) => ({ query: { workspaceId: w.workspaceId } }),
  "GET /buckets/effective/:entityType/:entityId": (t) => [
    { path: { entityType: "TASK", entityId: t.taskId } }, { path: { entityType: "PROJECT", entityId: t.projectId } },
  ],
  "GET /teams/:teamId/analytics": () => ({ query: { startDate: "2020-01-01", endDate: "2030-01-01" } }),

  // Entries and what is linked to them
  "GET /cross-entity-links": (t, w) => [
    { query: { recordId: w.recordId, fieldId: w.linkFieldId } },
    { query: { entityType: "project", entityId: t.projectId, workspaceId: w.workspaceId } },
    { query: { entityType: "task", entityId: t.taskId, workspaceId: w.workspaceId } },
  ],
  "GET /base-records": (_t, w) => [
    { query: { sourceKind: "custom", sourceId: w.tableId } },
    ...["tasks", "projects", "routine_runs"].map((sourceId) => ({ query: { sourceKind: "system", sourceId, workspaceId: w.workspaceId } })),
  ],
  "GET /system-tables/:systemKey/records": (_t, w) =>
    ["tasks", "projects", "routine_runs"].map((systemKey) => ({ path: { systemKey }, query: { workspaceId: w.workspaceId } })),
  "GET /base-records/:recordId/links": (_t, w) => ({ query: { fieldId: w.linkFieldId } }),
  "GET /entity-forms/:entityType/:entityId": (t) => [
    { path: { entityType: "project", entityId: t.projectId } }, { path: { entityType: "page", entityId: t.pageId } },
  ],

  // Apps, processes, forms
  "GET /apps/:appId/wires/dispatch-preview": () => ({ query: { sourceEvent: "task.created" } }),
  "GET /drafts/:draftId/revisions/:version/diff": () => ({ path: { version: "1" } }),
  "GET /workspaces/:workspaceId/form-process-instances": () => [{}, { query: { search: "ZZ" } }, { query: { format: "table" } }],
  "GET /workspaces/:workspaceId/forms/by-slug/:slug": () => ({ path: { slug: "request" } }),

  // Settings
  "GET /admin/notification-rules/:typeKey/messages/:channelKey": () => ({ path: { typeKey: "task.assigned", channelKey: "email" } }),
  "GET /workspaces/:workspaceId/notification-rules/:typeKey/messages/:channelKey": () => ({ path: { typeKey: "task.assigned", channelKey: "email" } }),
  "GET /user-preferences/:key": () => ({ path: { key: "appearance" } }),
  "GET /invites/:token": () => ({ path: { token: NOBODYS } }),
  "GET /uploads/:workspaceId/:filename": () => ({ path: { filename: NOBODYS } }),

  // Reports
  "GET /reports/:reportId/snapshots/:day": () => ({ path: { day: SAVED_DAY } }),
  "POST /reports/:reportId/data": (t) => ({
    body: {
      widgetConfigs: [
        { widgetId: "a", config: { sourceKind: "projects", metric: "tasks_by_project", timeRange: { preset: "all" } } },
        { widgetId: "b", config: { sourceKind: "projects", metric: "task_list", sourceIds: [t.projectId], timeRange: { preset: "all" } } },
        { widgetId: "c", config: { sourceKind: "processes", metric: "queue_depth", sourceIds: [t.processId], timeRange: { preset: "all" } } },
      ],
    },
  }),
  "POST /reports/:reportId/export/csv": (_t, w) => ({ body: { widgetId: w.widgetId } }),

  // Pages
  "GET /workspaces/:workspaceId/pages/search": () => ({ query: { q: "ZZ", query: "ZZ" } }),
  "POST /workspaces/:workspaceId/pages/search/advanced": () => ({ body: { text: "page" } }),
  "GET /:entityType/:entityId/versions": (t) => [
    { path: { entityType: "page", entityId: t.pageId } }, { path: { entityType: "whiteboard", entityId: t.boardId } }, { path: { entityType: "workflow", entityId: t.workflowId } },
  ],
  "GET /:entityType/:entityId/versions/:snapshotId": (t) => ({ path: { entityType: "page", entityId: t.pageId, snapshotId: t.pageVersionId } }),
  "GET /page-templates/:templateId/versions/:v1/diff/:v2": (_t, w) => ({ path: { v1: w.versionId, v2: w.nextVersionId } }),
  "GET /wikis/:wikiId": (_t, w) => [{}, { path: { wikiId: w.wikiId } }],
  "GET /wikis/:wikiId/staleness": (_t, w) => [{}, { path: { wikiId: w.wikiId } }],
  "GET /whiteboards/:id/drawio": (t) => ({ path: { id: t.diagramId } }),
  "GET /whiteboards/:id/drawio/pages": (t) => ({ path: { id: t.diagramId } }),
  "GET /whiteboards/:whiteboardId": (t) => [{}, { path: { whiteboardId: t.diagramId } }],
  "GET /whiteboards/:whiteboardId/permissions": (_t, w) => ({ path: { whiteboardId: w.shelfBoardId } }),
  "GET /whiteboards/:whiteboardId/embeds": (_t, w) => [{}, { path: { whiteboardId: w.shelfBoardId } }],
  "GET /library/:kind/folders/:folderId/permissions": (_t, w) => [
    { path: { kind: "whiteboard", folderId: w.folderId } }, { path: { kind: "diagram", folderId: w.diagramFolderId } },
  ],
  "GET /workspaces/:workspaceId/library/:kind/folders": () => ["whiteboard", "diagram"].map((kind) => ({ path: { kind } })),
  "GET /public/:workspaceSlug/:pageSlug": (t) => ({ path: { pageSlug: t.publicSlug } }),
  "PATCH /pages/:pageId": () => ({ body: { title: "New" } }),
  "POST /pages/:pageId/move": () => ({ body: { parentPageId: null } }),
  "PUT /pages/:pageId/document": () => ({ body: { baseVersion: 0, blocks: [] } }),
  "POST /pages/:pageId/blocks": () => ({ body: { type: "paragraph", content: text, position: 9 } }),
  "PATCH /pages/:pageId/blocks/:blockId": () => ({ body: { content: text } }),
  "POST /pages/:pageId/blocks/batch": (t) => ({ body: { operations: [{ op: "delete", blockId: t.blockId }] } }),
  "POST /pages/:pageId/blocks/reorder": (t) => ({ body: { blocks: [{ id: t.blockId, position: 5 }] } }),
  "POST /pages/:pageId/blocks/sync": (t) => ({ body: { blockId: t.blockId } }),
  "POST /pages/:pageId/blocks/sync-ref": (t) => ({ body: { canonicalBlockId: t.blockId } }),
  "POST /pages/:pageId/blocks/:blockId/execute": (t) => ({ path: { blockId: t.buttonId } }),
  "POST /pages/:pageId/blocks/:blockId/submit": (t) => ({ path: { blockId: t.formBlockId }, body: { values: { q: "New" } } }),
  "GET /pages/:pageId/blocks/:blockId/submissions": (t) => ({ path: { blockId: t.formBlockId } }),
  "DELETE /pages/:pageId/blocks/:blockId/submissions/:submissionId": (t) => ({ path: { blockId: t.formBlockId } }),
  "GET /pages/:pageId/embeds/:blockId/data": (t) => ({ path: { blockId: t.formBlockId } }),
  "POST /pages/:pageId/comments": () => ({ body: { content: text } }),
  "POST /pages/:pageId/permissions": (_t, w) => ({ body: { subjectType: "user", subjectId: w.tarek.id, level: "view" } }),
  "POST /pages/:pageId/automations": () => ({ body: { name: "New", triggerType: "status_changed", triggerConfig: {}, actions: [] } }),
  "PATCH /pages/:pageId/automations/:automationId": () => ({ body: { name: "New" } }),
  "POST /pages/:pageId/whiteboards": () => ({ body: { title: "New", kind: "whiteboard" } }),
  "POST /pages/:pageId/whiteboard-embeds": (t) => ({ body: { whiteboardId: t.boardId } }),
  "DELETE /pages/:pageId/whiteboard-embeds/:blockId": (t) => ({ path: { blockId: t.embedId } }),
  "POST /pages/:pageId/pin": (t) => ({ path: { pageId: t.subPageId } }),
  "POST /pages/:pageId/restore": (t) => ({ path: { pageId: t.removedPageId } }),
  "POST /pages/:pageId/views": (_t, w) => ({ body: { workspaceId: w.workspaceId } }),
};

/** The calls for a route with these things. A route without an example fails here, with its name. `own` is used in place of its example. */
export function requestsFor(route: string, t: Things, w: ExampleWorld, me: Person = w.olaf, own?: MakeExample): (Request & Pick<Example, "refusal" | "mixed">)[] {
  const [method, pattern] = route.split(" ") as [string, string];
  const asked = { ...w, me };
  const ids: Ids = {};
  for (const [start, names] of Object.entries(IDS)) if (pattern.startsWith(start)) Object.assign(ids, names(t, asked));
  return [(own ?? REQUESTS[route] ?? NAMING_REQUESTS[route] ?? STAYING_REQUESTS[route])?.(t, asked) ?? {}].flat().map(({ path = {}, query = {}, ...rest }) => {
    const url = pattern.replace(/:(\w+)/g, (_all, name: string) => {
      const id = path[name] ?? ids[name];
      if (typeof id !== "string") throw new Error(`${route}: closed-project-examples.ts has no example for :${name}`);
      return encodeURIComponent(id);
    });
    const asks = Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined);
    return { method, url: asks.length > 0 ? `${url}?${new URLSearchParams(asks).toString()}` : url, ...rest };
  });
}

// ─── Assistant tools ─────────────────────────────────────────────────────────

type Args = Record<string, unknown>;
export type MakeArgs = (t: Things, w: Asked) => Args | Args[];

/** Ids that mean something else in these tools. The names are those of the address, also where a tool writes form_id. */
const IDS_OF_TOOLS: readonly (readonly [tools: RegExp, ids: (t: Things, w: Asked) => Ids])[] = [
  [/form_process/, (t, w) => ({ templateId: t.runTemplateId, instanceId: t.processRunId, triggerFormId: w.formId })],
  [/process_checklist/, (_t, w) => ({ templateId: w.checklistId, runId: w.checklistRunId })],
  [/process_dashboard/, (t) => ({ processTemplateId: t.processId })],
  [/space_entry/, (_t, w) => ({ entryId: w.recordId })],
  [/^forms_|^submissions_/, (_t, w) => ({ formId: w.formId })],
  [/app_template/, (_t, w) => ({ templateId: w.appTemplateId })],
  [/^resolve_comment$/, (t) => ({ commentId: t.pageCommentId })],
  [/drawio/, (t) => ({ whiteboardId: t.diagramId })],
];

/** Arguments that a tool needs besides its ids, or that have to fit. */
export const TOOL_CALLS: Record<string, MakeArgs> = {
  // Projects and tasks
  add_project_member: (_t, w) => ({ userId: w.nils.id }),
  remove_project_member: (t) => ({ memberId: t.memberId }),
  replace_project_document: () => ({ sections: [{ key: "scope", title: "Scope", content: "New" }] }),
  update_project: () => ({ name: "New" }),
  update_section: () => ({ name: "New" }),
  update_task: () => ({ title: "New" }),
  move_task: (t) => [{ sectionId: t.sectionId }, { projectId: t.projectId }],
  search_tasks: (t) => [{}, { search: "ZZ" }, { projectId: t.projectId }],
  list_tasks: () => [{}, { includeSubtasks: true }],
  create_task_attachment_from_url: () => ({ sourceUrl: NO_ADDRESS }),
  create_comment_attachment_from_url: () => ({ sourceUrl: NO_ADDRESS }),
  update_task_guidance: () => ({ quickNotes: text }),
  log_task_error: (t) => ({ taskId: t.doneId }),

  // Pages
  get_page_fingerprints: (t) => ({ pageIds: [t.pageId] }),
  append_blocks: () => ({ blocks: [{ type: "paragraph", content: text }] }),
  insert_blocks: (t) => ({ afterBlockId: t.blockId, blocks: [{ type: "paragraph", content: text }] }),
  update_block: () => ({ content: text }),
  update_block_by_index: () => ({ content: text }),
  update_page: () => ({ title: "New" }),
  reorder_blocks: (t) => ({ blockIds: [t.blockId] }),
  move_page: (t) => ({ projectId: t.projectId }),
  restore_page: (t) => ({ pageId: t.removedPageId }),
  create_template: (t) => ({ sourcePageId: t.pageId }),
  create_button_block: () => ({ actions: [{ type: "open_url", config: { url: "https://example.test" } }] }),
  create_progress_block: () => ({ phases: [{ label: "New", status: "pending" }] }),
  create_guidance_block: () => ({ quickNotes: "New" }),
  create_scorecard_block: () => ({ items: [{ label: "New", maxScore: 5 }] }),
  create_gate_block: () => ({ items: [{ label: "New" }] }),
  create_whiteboard_embed_block: (_t, w) => ({ whiteboardId: w.shelfBoardId }),
  list_pages: (t) => [{}, { projectId: t.projectId }, { parentPageId: t.pageId }],
  search_pages: (t) => [{ query: "ZZ" }, { query: "page", projectId: t.projectId }],
  get_wiki: (_t, w) => [{}, { wikiId: w.wikiId }],
  get_wiki_staleness: (_t, w) => [{}, { wikiId: w.wikiId }],

  // Tables, spaces and forms
  list_base_records: (_t, w) => tableSources(w),
  query_base_records: (_t, w) => tableSources(w).map((source) => ({ ...source, filter: { op: "and", conditions: [] } })),
  list_base_views: (_t, w) => tableSources(w),
  search_base_records: () => ({ query: "Entry" }),
  manage_record_links: () => ({ action: "list" }),
  list_cross_entity_links: (t, w) => [{ recordId: w.recordId }, { entityType: "task", entityId: t.taskId }, { entityType: "project", entityId: t.projectId }],
  forms_get: (_t, w) => ({ form_id: w.formId }),
  forms_validate_schema: () => ({ fields: [{ key: "wish", type: "text", label: "Wish" }] }),
  forms_test_expression: () => ({ rule: { type: "always" }, values: {} }),
  forms_test_cascade: () => ({ child_field_key: "wish", parent_values: {} }),
  forms_test_action: () => ({ trigger: "on_submit", values: {} }),
  option_sources_resolve: (_t, w) => ({ source_id: w.sourceId }),

  // Processes, calendar, boards, versions
  validate_form_process_template_spec: () => ({ spec: { nodes: [], edges: [] } }),
  simulate_form_process_run: () => ({ steps: [] }),
  list_form_process_instances: (t) => [{}, { template_id: t.runTemplateId }],
  query_calendar_range: (t) => [{ from: "2026-01-01", to: "2027-12-31" }, { from: "2026-01-01", to: "2027-12-31", projectIds: [t.projectId] }],
  list_entity_calendar_memberships: (t) => ({ entityType: "PROJECT", entityId: t.projectId }),
  find_whiteboard: () => ({ query: "ZZ" }),
  list_whiteboards: () => [{}, { q: "ZZ" }, { location: "all" }],
  get_shape: () => ({ shapeId: "one" }),
  get_connection: () => ({ connectionId: "line" }),
  list_record_activity: (_t, w) => ({ tableId: w.tableId }),
  list_entity_versions: (t) => [{ entityType: "PAGE", entityId: t.pageId }, { entityType: "WHITEBOARD", entityId: t.boardId }],
  list_workspace_activity: (t) => [{}, { taskId: t.taskId }],
};

function tableSources(w: ExampleWorld) {
  return [{ sourceKind: "custom", sourceId: w.tableId }, ...["tasks", "projects"].map((sourceId) => ({ sourceKind: "system", sourceId }))];
}

const camelCase = (name: string): string => name.replace(/_(\w)/g, (_all, letter: string) => letter.toUpperCase());

/** Every call of a tool for these things. Fails on a needed argument that nobody gave a value. `own` as in requestsFor. */
export function callsOfTool(tool: ToolDefinition, t: Things, w: ExampleWorld, me: Person = w.olaf, own?: MakeArgs): Args[] {
  const asked = { ...w, me };
  const ids: Ids = IDS[""]!(t, asked);
  for (const [tools, names] of IDS_OF_TOOLS) if (tools.test(tool.name)) Object.assign(ids, names(t, asked));
  const { properties = {}, required = [] } = tool.inputSchema as { properties?: Record<string, { type?: string; enum?: unknown[] }>; required?: string[] };
  return [(own ?? TOOL_CALLS[tool.name] ?? NAMING_TOOLS[tool.name] ?? STAYING_TOOLS[tool.name])?.(t, asked) ?? {}].flat().map((given) => {
    const args: Args = { ...given };
    for (const name of required.filter((one) => !(one in given))) {
      const { type, enum: choices } = properties[name] ?? {};
      const usual = { string: "New", number: 0, integer: 0, boolean: true }[type ?? "string"];
      const value = /id$/i.test(name) ? ids[camelCase(name)] : (choices?.[0] ?? usual);
      if (value === undefined) throw new Error(`${tool.name}: closed-project-examples.ts has no example for ${name}`);
      args[name] = value;
    }
    return args;
  });
}
