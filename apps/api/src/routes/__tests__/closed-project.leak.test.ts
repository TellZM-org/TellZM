/**
 * Spec 086, FR-020 and SC-001: calls every request that only reads, as three people who cannot open some projects, and
 * searches the answers for what belongs to those projects.
 *
 * A new request is called without a change here, when closed-project-examples.ts has its ids. `reasons` says why a
 * request proves less than the others.
 */
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll } from "vitest";
import { loadEdition } from "../../edition/load.js";
import { accessManifest } from "../../lib/access-manifest.js";
import { projectContentOfRoute } from "../../lib/project-content.js";
import { teardownAuthzHarness } from "./authz-harness.js";
import { ask, buildWholeApp, type Request } from "./closed-project-app.js";
import { requestsFor } from "./closed-project-examples.js";
import { proveNoLeaks, type Reasons } from "./closed-project-leaks.js";

await loadEdition();
const manifest = accessManifest();

/** Requests with POST that only read. */
const READING_POSTS = [
  "POST /workspaces/:workspaceId/pages/search/advanced", "POST /reports/:reportId/data", "POST /reports/:reportId/export/csv",
];
const routes = Object.keys(manifest).filter((route) => route.startsWith("GET ") || READING_POSTS.includes(route));

const reasons: Reasons = {
  onPurpose: [
    ["GET /public/:workspaceSlug/:pageSlug", "a page that somebody published for the whole world"],
  ],
  bareIds: [
    ["GET /workspaces/:workspaceId/workflows", "projectId", "a workflow keeps its project"],
    ["GET /workflows/:workflowId", "projectId", "a workflow keeps its project"],
    ["GET /form-process-templates/:templateId", "processTemplateId", "a stage keeps the process it starts"],
    ["GET /form-process-instances/:instanceId", "processTemplateId", "a stage keeps the process it starts"],
    ["GET /workspaces/:workspaceId/templates/:templateId/review-document", "processTemplateId", "a stage keeps the process it starts"],
    ["GET /process-review-documents/:instanceId", "processTemplateId", "a stage keeps the process it starts"],
  ],
  refused: [
    ["GET /admin/*", "for the administrators of the installation"],
    ["GET /health*", "registered with the server, not with the routes"],
    ["GET /diagnostics/*", "exist only with DIAGNOSTICS_ENABLED"],
    ["GET /integrations/google/*", "Google Sheets is not set up in a test; its mappings name tables"],
    ["GET /workspaces/:workspaceId/form-process-instances/:instanceId/document.pdf", "needs a browser; prints the review document"],
    ["GET /exports/:jobId/download", "needs a finished archive; the export is for owners and admins"],
    ["GET /export-jobs/:jobId", "only for the person who asked: Lena, in the example"],
    ["GET /jobs/:jobId", "the state of a copy of the workspace, for the person who started it"],
    ["GET /uploads/:workspaceId/:filename", "a file with a name nobody can guess"],
    ["GET /thumbnails/:whiteboardId.svg", "a picture with a name nobody can guess"],
    ["GET /invites/:token", "needs an open invitation; names the workspace"],
    ["GET /email/unsubscribe", "leads to a page"],
    ["GET /oauth/authorize", "sign-in of assistants"],
    ["GET /oauth/client-info", "sign-in of assistants"],
    ["GET /.well-known/openid-configuration", "sign-in of assistants"],
    ["GET /auth/saml/*", "sign-in of a company"],
    ["GET /forms/views/:token/relations/:fieldId", "a form of a space never searches linked entries"],
    ["GET /mcp", "the assistant: closed-project.tools.leak.test.ts"],
    ["GET /mcp/whoami", "the assistant: closed-project.tools.leak.test.ts"],
    ["GET /", "the assistant's address"],
    ["GET /:workspaceSlug", "the assistant's address"],
    ["GET /billing/plan", "removed"],
    ["GET /workspaces/:workspaceId/move/access-loss", "needs a second company"],
  ],
  nothingClosed: [
    ["GET /apps/:appId/permissions", "people of an app"],
    ["GET /apps/:appId/wires/dispatch-preview", "names actions, not where they write"],
    ["GET /buckets/effective/:entityType/:entityId", "the caller's own bucket, the same answer for an unknown id"],
    ["GET /teams/:teamId/analytics", "figures: compared before and after a busy day"],
    ["GET /base-records/:recordId", "its links have a request of their own"],
    ["GET /base-records/:recordId/*", "links between entries of tables"],
    ["GET /workspaces/:workspaceId/base-records/:recordId/activity", "changes of an entry"],
    ["GET /spaces/:spaceId/entries/:entryId/*", "comments, reactions and followers of an entry"],
    ["GET /base-tables/:tableId/records", "where an entry came from is not named"],
    ["GET /spaces/:spaceId/entries", "where an entry came from is not named"],
    ["GET /workspaces/:workspaceId/page-templates", "templates are copies without a project"],
    ["GET /page-templates/:templateId*", "templates are copies without a project"],
    ["GET /forms/public/:token", "the form alone"],
    ["GET /notifications", "closed-project.live.work.leak.test.ts"],
  ],
  onlyOwn: [
    ["GET /deleted-items", "deleted by the caller"],
    ["GET /dashboard/tasks", "assigned to the caller"],
    ["GET /my-work/dashboard", "assigned to the caller"],
    ["GET /workspaces/:workspaceId/time-entries", "written by the caller"],
    ["GET /workspaces/:workspaceId/work-feed", "assigned to the caller"],
    ["GET /me/form-process-instances", "runs of the caller"],
    ["GET /users/me/*", "pages of the caller"],
    ["GET /workspaces/:workspaceId/my-pages", "pages of the caller"],
    ["GET /workspaces/:workspaceId/shared-pages", "pages shared with the caller"],
    ["GET /workspaces/:workspaceId/members as gina", "a guest does not see who else is invited"],
    ["GET /webhook-endpoints/:endpointId/deliveries", "the contents are for the person who made the subscription"],
    ["GET /reports/:reportId/snapshots/:day", "a saved figure with a closed project in it is hidden as a whole (spec 084)"],
  ],
};

let app: FastifyInstance;
beforeAll(async () => {
  ({ app } = await buildWholeApp());
});
afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

const sent = ({ url, body }: Request): string => (body ? `${url} ${JSON.stringify(body)}` : url);

proveNoLeaks({
  names: new Map(routes.map((route) => [route, projectContentOfRoute(route)?.[0] ?? manifest[route]?.projects ?? "no"])),
  reasons,
  prepare: async (w) => {
    // The first request of a person makes their own workspace and its table.
    for (const person of [w.olaf, w.lena, w.gina, w.nils]) {
      for (const url of ["/my-workspace", "/my-gtd"]) await ask(app, person, { method: "GET", url });
    }
  },
  callsFor: (w, person, route) => {
    const requests = [w.a, w.b, w.c].flatMap((things) => requestsFor(route, things, w, w[person]));
    return [...new Map(requests.map((request) => [sent(request), request]))].map(([asked, request]) => ({
      asked,
      ask: async () => {
        const { status, body } = await ask(app, w[person], request);
        return { ok: status < 300, body };
      },
    }));
  },
});
