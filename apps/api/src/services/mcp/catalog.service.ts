// Catalog of MCP-callable resources, operations, parameters, scopes.
// Returned by `GET /mcp/catalog` (T111). Used to render docs.tellzm.com/n8n
// and to power the n8n node's `listAvailableActions` op.

export type CatalogParam = {
  name: string;
  type: "string" | "number" | "boolean" | "json" | "datetime" | "enum" | "filter-tree";
  required: boolean;
  enumValues?: string[];
  description: string;
  example?: unknown;
};

export type CatalogOperation = {
  id: string;
  label: string;
  description: string;
  requiredScope: string;
  parameters: CatalogParam[];
  returns: "single" | "array" | "void";
  bulk: boolean;
};

export type CatalogModule = {
  id: string;
  label: string;
  group: "work" | "knowledge" | "data" | "automation" | "admin";
  description: string;
  v1Status: "launch" | "patch";
  operations: CatalogOperation[];
};

export type Catalog = {
  version: string;
  modules: CatalogModule[];
};

let cached: Catalog | null = null;

export function buildCatalog(): Catalog {
  if (cached) return cached;
  cached = {
    version: "1.0.0",
    modules: MODULE_CATALOG,
  };
  return cached;
}

// Static catalog. Hand-maintained for now; future work can derive it from
// MCP tool registrations at server boot.
// Exported for describe_tools + the skill reference generator (feature 077).
export const MODULE_CATALOG: CatalogModule[] = [
  {
    id: "task",
    label: "Task",
    group: "work",
    v1Status: "launch",
    description: "Tasks within projects — todos, checklist items, recipes.",
    operations: [
      { id: "get", label: "Get a task", description: "Get one task by id", requiredScope: "tasks.read", returns: "single", bulk: false, parameters: [{ name: "taskId", type: "string", required: true, description: "Task id" }] },
      { id: "list", label: "List tasks", description: "List tasks with filters; paginates", requiredScope: "tasks.read", returns: "array", bulk: false, parameters: [
        { name: "projectId", type: "string", required: false, description: "Filter to a project" },
        { name: "status", type: "enum", required: false, enumValues: ["todo", "in_progress", "done", "blocked"], description: "Filter by status" },
        { name: "assigneeId", type: "string", required: false, description: "Filter by assignee" },
      ] },
      { id: "search", label: "Search tasks", description: "Full-text search", requiredScope: "tasks.read", returns: "array", bulk: false, parameters: [{ name: "q", type: "string", required: true, description: "Search query" }] },
      { id: "create", label: "Create a task", description: "Create a new task", requiredScope: "tasks.write", returns: "single", bulk: true, parameters: [{ name: "title", type: "string", required: true, description: "Task title" }, { name: "projectId", type: "string", required: true, description: "Owning project" }] },
      { id: "update", label: "Update a task", description: "Update fields", requiredScope: "tasks.write", returns: "single", bulk: true, parameters: [{ name: "taskId", type: "string", required: true, description: "Task id" }] },
      { id: "delete", label: "Delete a task", description: "Soft-delete", requiredScope: "tasks.write", returns: "void", bulk: false, parameters: [{ name: "taskId", type: "string", required: true, description: "Task id" }] },
      { id: "complete", label: "Complete a task", description: "Mark as done", requiredScope: "tasks.write", returns: "single", bulk: false, parameters: [{ name: "taskId", type: "string", required: true, description: "Task id" }] },
    ],
  },
  { id: "project", label: "Project", group: "work", v1Status: "launch", description: "Containers for tasks and sections.", operations: [
    { id: "get", label: "Get a project", description: "By id or slug", requiredScope: "projects.read", returns: "single", bulk: false, parameters: [{ name: "projectId", type: "string", required: true, description: "Project id or slug" }] },
    { id: "list", label: "List projects", description: "All projects in the workspace", requiredScope: "projects.read", returns: "array", bulk: false, parameters: [] },
    { id: "create", label: "Create a project", description: "New project", requiredScope: "projects.write", returns: "single", bulk: false, parameters: [{ name: "name", type: "string", required: true, description: "Project name" }] },
    { id: "update", label: "Update a project", description: "Update fields", requiredScope: "projects.write", returns: "single", bulk: false, parameters: [{ name: "projectId", type: "string", required: true, description: "Project id" }] },
    { id: "delete", label: "Delete a project", description: "Soft-delete", requiredScope: "projects.write", returns: "void", bulk: false, parameters: [{ name: "projectId", type: "string", required: true, description: "Project id" }] },
  ] },
  { id: "form", label: "Form", group: "data", v1Status: "launch", description: "Custom forms + submissions.", operations: [
    { id: "get", label: "Get a form", description: "", requiredScope: "forms.read", returns: "single", bulk: false, parameters: [{ name: "formId", type: "string", required: true, description: "" }] },
    { id: "list", label: "List forms", description: "", requiredScope: "forms.read", returns: "array", bulk: false, parameters: [] },
    { id: "listSubmissions", label: "List form submissions", description: "", requiredScope: "forms.read", returns: "array", bulk: false, parameters: [{ name: "formId", type: "string", required: true, description: "" }] },
    { id: "submit", label: "Submit a form", description: "Server-side submit", requiredScope: "forms.write", returns: "single", bulk: false, parameters: [{ name: "formId", type: "string", required: true, description: "" }, { name: "values", type: "json", required: true, description: "Field values" }] },
  ] },
  { id: "formProcess", label: "Form-Process", group: "automation", v1Status: "launch", description: "Multi-stage processes triggered by forms.", operations: [
    { id: "listTemplates", label: "List templates", description: "", requiredScope: "processes.read", returns: "array", bulk: false, parameters: [] },
    { id: "trigger", label: "Trigger a form-process instance", description: "Create a new instance from a published template", requiredScope: "processes.write", returns: "single", bulk: false, parameters: [{ name: "templateId", type: "string", required: true, description: "" }, { name: "payload", type: "json", required: true, description: "Trigger form values" }] },
    { id: "fireAction", label: "Fire a stage action", description: "Approve, reject, cancel, etc.", requiredScope: "processes.write", returns: "single", bulk: false, parameters: [{ name: "instanceId", type: "string", required: true, description: "" }, { name: "action", type: "enum", required: true, enumValues: ["approve", "reject", "cancel", "request", "review"], description: "" }] },
  ] },
  { id: "page", label: "Page", group: "knowledge", v1Status: "launch", description: "Pages with blocks, comments, version history.", operations: [
    { id: "get", label: "Get a page", description: "", requiredScope: "pages.read", returns: "single", bulk: false, parameters: [{ name: "pageId", type: "string", required: true, description: "" }] },
    { id: "list", label: "List pages", description: "", requiredScope: "pages.read", returns: "array", bulk: false, parameters: [] },
    { id: "search", label: "Search pages", description: "", requiredScope: "pages.read", returns: "array", bulk: false, parameters: [{ name: "q", type: "string", required: true, description: "" }] },
    { id: "create", label: "Create a page", description: "", requiredScope: "pages.write", returns: "single", bulk: false, parameters: [{ name: "title", type: "string", required: true, description: "" }] },
    { id: "update", label: "Update a page", description: "", requiredScope: "pages.write", returns: "single", bulk: false, parameters: [{ name: "pageId", type: "string", required: true, description: "" }] },
    { id: "appendBlocks", label: "Append blocks", description: "Append one or more blocks", requiredScope: "pages.write", returns: "single", bulk: false, parameters: [{ name: "pageId", type: "string", required: true, description: "" }, { name: "blocks", type: "json", required: true, description: "Array of block objects" }] },
  ] },
  { id: "dataTable", label: "Data Table", group: "data", v1Status: "launch", description: "Bases / data tables with views and records.", operations: [
    { id: "listTables", label: "List tables", description: "", requiredScope: "base.read", returns: "array", bulk: false, parameters: [] },
    { id: "listRecords", label: "List records", description: "", requiredScope: "base.read", returns: "array", bulk: false, parameters: [{ name: "tableId", type: "string", required: true, description: "" }] },
    { id: "createRecord", label: "Create record", description: "", requiredScope: "base.write", returns: "single", bulk: true, parameters: [{ name: "tableId", type: "string", required: true, description: "" }, { name: "values", type: "json", required: true, description: "" }] },
    { id: "upsertRecord", label: "Upsert record", description: "Key-based upsert", requiredScope: "base.write", returns: "single", bulk: false, parameters: [{ name: "tableId", type: "string", required: true, description: "" }, { name: "keyField", type: "string", required: true, description: "" }, { name: "values", type: "json", required: true, description: "" }] },
  ] },
  { id: "calendar", label: "Calendar", group: "work", v1Status: "launch", description: "Sub-calendars + calendar events.", operations: [
    { id: "listSubCalendars", label: "List sub-calendars", description: "", requiredScope: "calendar.read", returns: "array", bulk: false, parameters: [] },
    { id: "createEvent", label: "Create event", description: "", requiredScope: "calendar.write", returns: "single", bulk: false, parameters: [{ name: "subCalendarId", type: "string", required: true, description: "" }, { name: "startAt", type: "datetime", required: true, description: "" }] },
    { id: "queryRange", label: "Query range", description: "Events between two dates", requiredScope: "calendar.read", returns: "array", bulk: false, parameters: [{ name: "startAt", type: "datetime", required: true, description: "" }, { name: "endAt", type: "datetime", required: true, description: "" }] },
  ] },
  { id: "routine", label: "Routine", group: "work", v1Status: "launch", description: "Recurring rituals — standups, retros, daily check-ins.", operations: [
    { id: "list", label: "List routines", description: "", requiredScope: "routines.read", returns: "array", bulk: false, parameters: [] },
    { id: "listRuns", label: "List runs", description: "", requiredScope: "routines.read", returns: "array", bulk: false, parameters: [{ name: "routineId", type: "string", required: true, description: "" }] },
  ] },
  // Patch-release modules — declared in catalog so docs show them as "coming soon"
  { id: "space", label: "Space", group: "knowledge", v1Status: "patch", description: "Dynamic spaces with categories and community features.", operations: [] },
  { id: "whiteboard", label: "Whiteboard", group: "knowledge", v1Status: "patch", description: "Excalidraw-powered whiteboards.", operations: [] },
  { id: "diagram", label: "Diagram", group: "knowledge", v1Status: "patch", description: "drawio-powered diagrams.", operations: [] },
  { id: "app", label: "App", group: "automation", v1Status: "patch", description: "Composable apps that bundle primitives + workflows.", operations: [] },
];

/** Module id used when a live tool does not map onto MODULE_CATALOG. */
export const OTHER_MODULE_ID = "other";

const MODULE_ALIASES: Record<string, string> = {
  tasks: "task",
  projects: "project",
  pages: "page",
  forms: "form",
  routines: "routine",
  spaces: "space",
  apps: "app",
  diagrams: "diagram",
  whiteboards: "whiteboard",
  calendars: "calendar",
  "data-table": "dataTable",
  datatable: "dataTable",
  "data_table": "dataTable",
  "form-process": "formProcess",
  formprocess: "formProcess",
  "form_process": "formProcess",
};

/**
 * Normalize a user-supplied module filter (e.g. "tasks") to a MODULE_CATALOG
 * id (e.g. "task"), or return the input when already a known id / "other".
 */
export function normalizeModuleId(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return trimmed;
  const lower = trimmed.toLowerCase();
  if (lower === OTHER_MODULE_ID) return OTHER_MODULE_ID;
  if (MODULE_ALIASES[lower]) return MODULE_ALIASES[lower]!;
  const known = MODULE_CATALOG.find((m) => m.id.toLowerCase() === lower);
  return known?.id ?? trimmed;
}

const SCOPE_PREFIX_TO_MODULE: Record<string, string> = {
  tasks: "task",
  projects: "project",
  forms: "form",
  pages: "page",
  base: "dataTable",
  calendar: "calendar",
  routines: "routine",
  space: "space",
  diagrams: "diagram",
  apps: "app",
};

/**
 * Map a live MCP tool onto a MODULE_CATALOG module id (or "other").
 * Used by `describe_tools` and the skill reference generator so both share
 * one grouping rule.
 */
export function moduleIdForTool(tool: {
  name: string;
  requiredScope: string | null;
}): string {
  const n = tool.name;
  if (
    n.includes("form_process") ||
    n.startsWith("get_form_process") ||
    n.startsWith("list_form_process") ||
    n.startsWith("create_form_process") ||
    n.startsWith("update_form_process") ||
    n.startsWith("suggest_form_process") ||
    n.includes("form_process_draft") ||
    n.startsWith("submit_form_process") ||
    n.startsWith("accept_form_process") ||
    n.startsWith("discard_form_process") ||
    n.startsWith("fire_form_process")
  ) {
    return "formProcess";
  }
  if (n.startsWith("forms_") || n.startsWith("form_")) return "form";
  if (n.includes("whiteboard") || n.includes("excalidraw")) return "whiteboard";
  if (n.includes("diagram") || n.includes("drawio")) return "diagram";
  if (n.includes("space") || n.includes("space_")) return "space";
  if (n.includes("wiki") || n.includes("page") || n.includes("entity_version")) return "page";
  if (n.includes("base_") || n.includes("cross_entity")) return "dataTable";
  if (n.includes("calendar") || n.includes("sub_calendar") || n.endsWith("_event") || n.includes("calendar_event")) {
    return "calendar";
  }
  if (n.includes("routine")) return "routine";
  if (n.startsWith("list_apps") || n.startsWith("get_app") || n.startsWith("create_app") || n.startsWith("update_app") || n.startsWith("delete_app") || n.includes("_wire") || n.includes("app_")) {
    return "app";
  }
  if (n.includes("task") && !n.includes("routine")) return "task";
  if (n.includes("project") || n.includes("section")) return "project";

  if (tool.requiredScope) {
    const prefix = tool.requiredScope.split(".")[0] ?? "";
    if (SCOPE_PREFIX_TO_MODULE[prefix]) return SCOPE_PREFIX_TO_MODULE[prefix]!;
  }
  return OTHER_MODULE_ID;
}
