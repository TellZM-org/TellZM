/**
 * Features that do not work from end to end yet (spec 081, FR-046). On a self-hosted installation their
 * routes answer 404, their assistant tools are absent and the web does not show them. The cloud is as it was.
 *
 * When a feature passes its walk, take it out here and in apps/web/src/edition/hidden-features.ts, and add
 * its key to oss/released-features.json: from then on it can never be hidden again (FR-045).
 */

export type HiddenFeature = {
  key: string;
  reason: string;
  /** `METHOD /path` — Fastify route pattern (request.routeOptions.url). */
  routes: readonly string[];
  /** MCP tool names that exist only to serve this feature (empty when none). */
  mcpTools: readonly string[];
};

export const HIDDEN_FEATURES: readonly HiddenFeature[] = [
  {
    key: "recurring_tasks",
    reason: "No UI creates or edits task recurrence rules; paused rules cannot be resumed reliably.",
    routes: [
      "POST /tasks/:taskId/recurring",
      "PATCH /tasks/:taskId/recurring",
      "DELETE /tasks/:taskId/recurring",
      "POST /tasks/:taskId/recurring/pause",
      "POST /tasks/:taskId/recurring/resume",
      "GET /workspaces/:workspaceId/recurring",
    ],
    mcpTools: [],
  },
  {
    key: "project_template_composition",
    reason:
      "Workspace project templates and component composition have no management UI; gallery import is unused.",
    routes: [
      "GET /templates/gallery",
      "GET /templates/gallery/:templateId",
      "POST /templates/gallery/:templateId/import",
      "GET /workspaces/:workspaceId/templates",
      "GET /templates/:templateId",
      "GET /templates/:templateId/components",
      "POST /templates/:templateId/components",
      "PATCH /templates/:templateId/components/:componentId",
      "DELETE /templates/:templateId/components/:componentId",
      "POST /templates/:templateId/components/reorder",
      "POST /templates/:templateId/instantiate",
      "POST /templates/:templateId/instantiate/preview",
    ],
    mcpTools: [],
  },
  {
    key: "page_automations",
    reason: "Page automation hooks are never invoked and no configuration UI exists.",
    routes: [
      "POST /pages/:pageId/automations",
      "GET /pages/:pageId/automations",
      "GET /pages/:pageId/automations/:automationId/logs",
      "PATCH /pages/:pageId/automations/:automationId",
      "DELETE /pages/:pageId/automations/:automationId",
    ],
    mcpTools: [],
  },
  {
    key: "page_schedules",
    reason: "Schedule cron is not parsed and schedules fire once without repeating.",
    routes: [
      "POST /workspaces/:workspaceId/page-schedules",
      "GET /workspaces/:workspaceId/page-schedules",
      "PATCH /page-schedules/:scheduleId",
      "DELETE /page-schedules/:scheduleId",
      "POST /page-schedules/:scheduleId/trigger",
    ],
    mcpTools: [],
  },
  {
    key: "page_publish",
    reason: "No working publish flow or public page renderer is wired to management APIs.",
    routes: [
      "POST /workspaces/:workspaceId/publish",
      "GET /public/:workspaceSlug/:pageSlug",
      "POST /public/:workspaceSlug/:pageSlug",
      "PATCH /published-pages/:id",
      "DELETE /published-pages/:id",
      "GET /workspaces/:workspaceId/published-pages",
    ],
    mcpTools: ["publish_page"],
  },
  {
    key: "custom_domains",
    reason: "No UI to add domains, no host-based routing, and verify/delete paths are broken.",
    routes: [
      "POST /workspaces/:workspaceId/domains",
      "GET /workspaces/:workspaceId/domains",
      "POST /domains/:domainId/verify",
      "DELETE /domains/:domainId",
    ],
    mcpTools: [],
  },
  {
    key: "guest_portals",
    reason: "Portal creation UI is broken and no guest sign-in or public portal view exists.",
    routes: [
      "POST /workspaces/:workspaceId/portals",
      "GET /workspaces/:workspaceId/portals",
      "GET /portals/:portalId",
      "PATCH /portals/:portalId",
      "DELETE /portals/:portalId",
      "GET /portals/:portalId/guests",
      "POST /portals/:portalId/guests",
      "DELETE /portals/:portalId/guests/:guestId",
    ],
    mcpTools: [],
  },
  {
    key: "process_pdf_export",
    reason: "PDF generation needs a headless browser that is not in the community image.",
    routes: [
      "GET /workspaces/:workspaceId/form-process-instances/:instanceId/document.pdf",
    ],
    mcpTools: [],
  },
];

const HIDDEN_ROUTES: ReadonlySet<string> = new Set(HIDDEN_FEATURES.flatMap((feature) => feature.routes));
const HIDDEN_MCP_TOOLS: ReadonlySet<string> = new Set(HIDDEN_FEATURES.flatMap((feature) => feature.mcpTools));

/** The server answers HEAD wherever it answers GET, so both are hidden together. */
export function isHiddenRoute(method: string, pattern: string | undefined): boolean {
  return pattern !== undefined && HIDDEN_ROUTES.has(`${method === "HEAD" ? "GET" : method} ${pattern}`);
}

export function isHiddenMcpTool(name: string): boolean {
  return HIDDEN_MCP_TOOLS.has(name);
}
