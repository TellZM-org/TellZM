/**
 * What every changing request and every writing assistant tool that touches project content does for somebody without a
 * right for tasks, projects and sections (spec 088, contracts/task-rights.md, net 4). Used by the no-right.*authz.test.ts
 * files. The doors come from project-content.ts; one that fits no line here fails, so that a new one has to be decided.
 *
 * The first line that fits counts, "*" as in project-content.ts. A door either
 *   asks one of the six rights: refused with the text of that right, and no row changes; or is
 *   "allowed": it works, and changes no row of a task, a project or a section but those named in `writes`.
 * A door with several example calls may have one answer for each of them, in their order.
 */
import type { WorkRight } from "@axon/shared-types";
import type { MakeArgs, MakeExample } from "./closed-project-examples.js";

export type Expected = WorkRight | "allowed";
export type Door = {
  /** Why it is allowed, or what is special about the refusal. */
  why?: string;
  /** Rows of WORK_ROWS that an allowed door changes. */
  writes?: readonly string[];
  /** One of `writes` that comes after the answer. The test waits for it, or it would land in the next one. */
  late?: string;
  /** Many at once: the request answers, and the refusal stands in the answer beside the thing. */
  listed?: true;
  /** Another text than that of `refusalText`, with any status of a refusal. */
  text?: string;
  /** With rights for own things the request is answered, and says so that the thing of somebody else was left as it is. */
  left?: string;
  /** What a member may read instead, where an allowed door is for its maker and for admins. */
  says?: string;
};
export type DoorLine = readonly [expected: Expected | readonly Expected[], pattern: string, door?: Door];

/** The rows of net 2 and 3: tasks, projects, sections and what hangs on them. */
export const WORK_ROWS: readonly string[] = [
  "Task", "Section", "Project", "ChecklistItem", "CustomFieldValue", "CustomField", "TaskTag", "TaskLink", "TaskWatcher", "RecurringRule",
  "ProjectView", "Attachment",
];

const COPY = ["Task", "Section", "Project", "ChecklistItem", "CustomFieldValue", "CustomField", "TaskTag", "TaskLink", "ProjectView"];
/** The address of the examples leads nowhere. */
const NO_FILE = "Could not fetch a file";
const NO_WIRE = "You do not hold create tasks";

const PAGE = "asks the right to edit or comment on the page";
const BOARD = "asks the right to edit the board or its page";
const APP = "asks who may edit or use the app";
const RUN = "a step of a run: asks whether it is the person's, or a right for processes";
const REPORT = "asks create_reports or manage_reports";
const TABLE = "an entry of a table or space: asks the role in the space";
const VERSION = "a version of a page, board or workflow: asks the right to edit it";
const OWN = "only the person's own";

export const DOORS_OF_ROUTES: readonly DoorLine[] = [
  // ── Tasks ──
  ["create_tasks", "POST /tasks"],
  [["edit_tasks", "edit_tasks", "delete_tasks", "create_tasks", "edit_tasks", "edit_tasks"], "POST /tasks/bulk", { listed: true }],
  ["edit_tasks", "PATCH /tasks/:taskId"],
  ["delete_tasks", "DELETE /tasks/:taskId"],
  ["edit_tasks", "POST /tasks/:taskId/move"],
  ["create_tasks", "POST /tasks/:taskId/duplicate"],
  ["edit_tasks", "POST /tasks/:taskId/reopen"],
  ["edit_tasks", "POST /projects/:projectId/tasks/reorder", { left: '"leftOut":1', why: "the order alone is no change of a task, another section is (FR-020)" }],
  ["edit_tasks", "PATCH /custom-fields/:fieldId/values", { why: "the values belong to the tasks, the field to the project" }],

  // ── What belongs to a task ──
  ["allowed", "* /tasks/:taskId/comments*", { why: "whoever sees a task may comment; a comment is changed by its author" }],
  ["allowed", "* /comments/:commentId/attachments*", { why: "a file in the own comment", writes: ["Attachment"] }],
  ["allowed", "* /tasks/:taskId/time-entries", { why: "own time" }],
  ["allowed", "* /time-entries/:entryId", { why: "own time" }],
  ["allowed", "* /tasks/:taskId/watchers*", { why: "whoever sees a task may watch it", writes: ["TaskWatcher"] }],
  ["allowed", "* /tasks/:taskId/checklist/:itemId/flag", { why: "a remark about the step; the item keeps the number of remarks", writes: ["ChecklistItem"] }],
  ["edit_tasks", "* /tasks/:taskId/*"],
  ["edit_tasks", "DELETE /attachments/:attachmentId"],

  // ── Projects and sections ──
  ["edit_projects", "PATCH /projects/:projectId"],
  ["delete_projects", "DELETE /projects/:projectId"],
  ["allowed", "POST /projects/:projectId/duplicate", { why: "a new project of the person: create_projects", writes: COPY }],
  ["allowed", "* /projects/:projectId/members*", { why: "asks manage_members or a leading role in the project (2026-12-11)" }],
  ["manage_sections", "* /projects/:projectId/sections*"],
  ["manage_sections", "* /sections/:sectionId"],
  ["edit_projects", "* /projects/:projectId/*"],
  ["edit_projects", "* /custom-fields/:fieldId"],
  ["allowed", "PUT /views/:viewId/columns", { why: "the own columns of the person" }],
  ["edit_projects", "PUT /views/:viewId/columns/default"],
  ["edit_projects", "* /spaces/:spaceId/projects*"],

  // ── The bin. The person deleted all of it, so nothing else stops them ──
  [
    ["delete_tasks", "delete_projects", "manage_sections", "edit_tasks", "edit_tasks", "allowed", "allowed"], "POST /deleted-items/:id/restore",
    { why: "the own comment and a page" },
  ],

  // ── Tasks made or changed by something else ──
  ["create_tasks", "POST /spaces/:spaceId/entries/:entryId/convert-to-task"],
  ["create_tasks", "POST /forms/:formId/automations"],
  ["create_tasks", "PATCH /form-automations/:automationId"],
  ["create_tasks", "POST /apps/:appId/wires", { text: NO_WIRE }],
  ["create_tasks", "PATCH /apps/:appId/wires/:wireId", { text: NO_WIRE }],
  ["create_tasks", "POST /pages/:pageId/blocks/:blockId/execute", { listed: true, why: "a button that makes a task, for whoever presses it" }],

  // ── People, own lists, teams ──
  ["allowed", "* /workspaces/:workspaceId/members/*", { why: "a person: asks manage_members and services/role-limits.ts" }],
  ["allowed", "* /workspaces/:workspaceId/permissions*", { why: "a grant: owners and admins", says: "permissions" }],
  ["allowed", "* /teams/:teamId/pins*", { why: "asks whether the person leads the team" }],
  ["allowed", "* /buckets/assign", { why: OWN }],
  ["allowed", "* /notifications/*", { why: OWN }],
  ["allowed", "PUT /calendar/memberships/:entityType/:entityId", { why: "a row of the calendar; the project stays as it is" }],

  // ── Processes, forms, templates ──
  ["allowed", "POST /workspaces/:workspaceId/process-templates", { why: "asks manage_processes; the project notes its process", writes: ["Project"] }],
  ["allowed", "POST /process-templates/:id/clone", { why: "a new project of the person", writes: COPY }],
  ["allowed", "DELETE /process-templates/:id", { why: "asks manage_processes; the project forgets its process", writes: ["Project"] }],
  ["allowed", "PATCH /process-templates/:id", { why: "asks manage_processes" }],
  ["allowed", "* /form-process-instances/*", { why: RUN }],
  ["allowed", "* /forms/:formId/links", { why: "asks edit_forms" }],
  ["allowed", "* /form-automations/:automationId", { why: "asks delete_forms" }],
  ["allowed", "POST /forms/public/:token/submit", { why: "the answers of a stranger" }],
  ["allowed", "* /templates/:templateId/instantiate*", { why: "a new project of the person: create_projects", writes: COPY }],

  // ── Reports, apps, workflows, the outside ──
  ["allowed", "* /reports/*", { why: REPORT }],
  ["allowed", "* /workspaces/:workspaceId/reports", { why: REPORT }],
  ["allowed", "* /apps/*", { why: `${APP}; a project of it stays without delete_projects` }],
  ["allowed", "* /app-templates/:templateId/install", { why: "admins only" }],
  ["allowed", "DELETE /workflows/:workflowId", { why: "its owner and admins", says: "Only an admin or the owner" }],
  ["allowed", "* /workflows/*", { why: "asks manage_workflows; its actions run with the rights of its owner" }],
  ["allowed", "* /workspaces/:workspaceId/workflows", { why: "asks manage_workflows" }],
  ["allowed", "* /integrations/*", { why: "asks manage_integrations" }],
  ["allowed", "* /webhook-endpoints/*", { why: "asks manage_integrations" }],
  ["allowed", "* /webhook-subscriptions*", { why: "a subscription: reads only" }],
  ["allowed", "POST /webhooks/*", { why: "another program, no person" }],
  ["allowed", "POST /workspaces/:workspaceId/export", { why: "owners and admins; reads only" }],
  ["allowed", "POST /workspaces/:workspaceId/duplicate", { why: "a new workspace of the person" }],

  // ── Tables and spaces ──
  ["allowed", "* /system-tables/*", { why: "always refused: read only" }],
  ["allowed", "* /base-records/*", { why: TABLE }],
  ["allowed", "* /base-tables/:tableId/records", { why: TABLE }],
  ["allowed", "* /cross-entity-links*", { why: `${TABLE}; the task or project stays as it is` }],
  ["allowed", "* /spaces/:spaceId/entries*", { why: TABLE }],

  // ── Pages and boards ──
  ["allowed", "* /pages/:pageId*", { why: PAGE }],
  ["allowed", "* /synced-blocks/*", { why: PAGE }],
  ["allowed", "* /workspaces/:workspaceId/pages*", { why: "a new page of the person in a project they see, or only reads" }],
  ["allowed", "* /workspaces/:workspaceId/page-templates", { why: "a template: a copy without a project" }],
  ["allowed", "* /page-templates/*", { why: "a template; its actions ask the right of each step" }],
  ["allowed", "* /workspaces/:workspaceId/page-schedules", { why: "makes pages" }],
  ["allowed", "* /page-schedules/*", { why: "makes pages" }],
  ["allowed", "* /workspaces/:workspaceId/publish", { why: PAGE }],
  ["allowed", "* /published-pages/*", { why: PAGE }],
  ["allowed", "* /workspaces/:workspaceId/wikis", { why: "a list of pages" }],
  ["allowed", "* /wikis/*", { why: "a list of pages" }],
  ["allowed", "* /workspaces/:workspaceId/portals", { why: "shows pages" }],
  ["allowed", "* /portals/*", { why: "shows pages" }],
  ["allowed", "* /workspaces/:workspaceId/whiteboards-library", { why: "a new board outside every project" }],
  ["allowed", "* /workspaces/:workspaceId/diagrams-library", { why: "a new diagram outside every project" }],
  ["edit_projects", "POST /whiteboards/:whiteboardId/promote", { why: "in the library the project does not count any more" }],
  ["allowed", "DELETE /whiteboards/:whiteboardId", { why: "its owner and admins", says: "Only the owner or workspace admin" }],
  ["allowed", "POST /whiteboards/:whiteboardId/restore", { why: "admins", says: "Only workspace admins" }],
  ["allowed", "* /whiteboards/*", { why: BOARD }],
  ["allowed", "* /versions/*", { why: VERSION }],
  ["allowed", "* /:entityType/:entityId/versions", { why: VERSION }],
];

export const DOORS_OF_TOOLS: readonly DoorLine[] = [
  ["edit_projects", "promote_whiteboard_to_library", { why: "in the library the project does not count any more" }],

  // ── Tasks ──
  ["create_tasks", "create_task"],
  ["edit_tasks", "update_task"],
  ["edit_tasks", "move_task"],
  ["delete_tasks", "delete_task"],
  ["edit_tasks", "set_task_field_value"],
  ["edit_tasks", "add_tag_to_task"],
  ["edit_tasks", "remove_tag_from_task"],
  ["edit_tasks", "create_task_attachment_from_url"],
  ["edit_tasks", "delete_attachment"],
  ["edit_tasks", "update_task_guidance"],
  ["edit_tasks", "toggle_checklist_item"],
  ["edit_tasks", "create_checklist_item"],
  ["edit_tasks", "set_checklist_item_mandatory"],
  ["edit_tasks", "delete_checklist_item"],
  ["edit_tasks", "log_task_error", { why: "opens the task again" }],
  ["allowed", "flag_checklist_item", { why: "a remark about the step; the item keeps the number of remarks", writes: ["ChecklistItem"] }],
  ["allowed", "*_task_comment", { why: "whoever sees a task may comment; a comment is changed by its author" }],
  ["allowed", "create_comment_attachment_from_url", { why: "a file in the own comment", writes: ["Attachment"], says: NO_FILE }],

  // ── Projects and sections ──
  ["edit_projects", "update_project"],
  ["edit_projects", "*_project_field"],
  ["edit_projects", "set_project_document_section"],
  ["edit_projects", "replace_project_document"],
  ["edit_projects", "link_project_to_space"],
  ["edit_projects", "unlink_project_from_space"],
  ["manage_sections", "*_section"],
  ["allowed", "*_project_member", { why: "asks manage_members or a leading role in the project (2026-12-11)" }],

  // ── Tasks made by something else ──
  ["create_tasks", "forms_add_action"],
  ["create_tasks", "forms_update_action"],
  ["create_tasks", "create_app_wire", { text: NO_WIRE }],
  ["create_tasks", "update_app_wire", { text: NO_WIRE }],

  // ── The rest ──
  ["allowed", "create_process_template", { why: "asks manage_processes; the project notes its process", writes: ["Project"] }],
  ["allowed", "clone_process_template", { why: "a new project of the person", writes: COPY }],
  ["allowed", "delete_process_template", { why: "asks manage_processes; the project forgets its process", writes: ["Project"] }],
  ["allowed", "update_process_template", { why: "asks manage_processes" }],
  ["allowed", "assign_to_bucket", { why: OWN }],
  ["allowed", "set_entity_calendar_memberships", { why: "a row of the calendar; the project stays as it is" }],
  ["allowed", "create_cross_entity_link", { why: `${TABLE}; the task or project stays as it is` }],
  ["allowed", "manage_record_links", { why: `${TABLE}; the task or project stays as it is` }],
  ["allowed", "forms_*", { why: "asks edit_forms or delete_forms" }],
  ["allowed", "submissions_submit", { why: "asks submit_forms; the task comes from the action of the form, saved by somebody with create_tasks", writes: ["Task"], late: "Task" }],
  ["allowed", "*form_process*", { why: RUN }],
  ["allowed", "*_report*", { why: REPORT }],
  ["allowed", "install_app_template", { why: "admins only" }],
  ["allowed", "*_app*", { why: `${APP}; a project of it stays without delete_projects` }],
  ["allowed", "*_base_record", { why: TABLE }],
  ["allowed", "bulk_records", { why: TABLE }],
  ["allowed", "*_space_entry", { why: TABLE }],
  ["allowed", "*whiteboard*", { why: BOARD }],
  ["allowed", "*_shape*", { why: BOARD }],
  ["allowed", "*_connection", { why: BOARD }],
  ["allowed", "*_drawio_*", { why: BOARD }],
  ["allowed", "auto_layout", { why: BOARD }],
  ["allowed", "set_z_order", { why: BOARD }],
  ["allowed", "*_wiki*", { why: "a list of pages" }],
  ["allowed", "*_entity_*", { why: VERSION }],
  ["allowed", "instantiate_template", { why: "a new page; the actions of the template ask the right of each step" }],
  ["allowed", "create_template", { why: "a template: a copy without a project" }],
  ["allowed", "*_page", { why: PAGE }],
  ["allowed", "*_block*", { why: PAGE }],
  ["allowed", "embed_*", { why: PAGE }],
  ["allowed", "*_comment", { why: PAGE }],
];

// ─── Example calls that differ from those of the 086 tests ───────────────────

/** Things that a person of these tests needs of their own: see `addPerson` in no-right-proof.ts. */
export type Own = {
  buttonId: string; linkId: string; tagId: string;
  bin: { taskId: string; projectId: string; sectionId: string; itemId: string; fileId: string; commentId: string; pageId: string };
};

export const REQUESTS_WITHOUT_RIGHT = (own: Own): Record<string, MakeExample> => ({
  "POST /projects/:projectId/tasks/reorder": (t) => ({ body: { items: [{ id: t.taskId, parentTaskId: null, sectionId: null }] } }),
  "POST /tasks/:taskId/watchers": () => ({ body: {} }),
  "DELETE /tasks/:taskId/watchers/:userId": (_t, w) => ({ path: { userId: w.me.id } }),
  "POST /tasks/:taskId/tags/:tagId": () => ({ path: { tagId: own.tagId } }),
  "POST /pages/:pageId/blocks/:blockId/execute": () => ({ path: { blockId: own.buttonId } }),
  "POST /deleted-items/:id/restore": () =>
    [
      ["Task", own.bin.taskId], ["Project", own.bin.projectId], ["Section", own.bin.sectionId], ["ChecklistItem", own.bin.itemId],
      ["Attachment", own.bin.fileId], ["Comment", own.bin.commentId], ["Page", own.bin.pageId],
    ].map(([entityType, id]) => ({ path: { id: id! }, body: { entityType } })),
});

export const TOOLS_WITHOUT_RIGHT = (own: Own): Record<string, MakeArgs> => ({
  add_tag_to_task: (t) => ({ taskId: t.taskId, tagId: own.tagId }),
  manage_record_links: (t, w) => [
    { action: "create", recordId: w.recordId, fieldId: w.relationFieldId, entityType: "task", entityId: t.secondId },
    { action: "delete", recordId: w.recordId, linkId: own.linkId },
  ],
});
