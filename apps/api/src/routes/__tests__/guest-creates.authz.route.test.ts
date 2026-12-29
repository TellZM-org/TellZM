/**
 * Spec 086 FR-015, beside guest-changes.authz.route.test.ts: a guest makes nothing in the workspace either, and nothing
 * outside projects that others use. Asked with the built-in role Guest: none of these requests needs a right that a role
 * gives, so the kind of membership is the only thing that can refuse.
 */
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { ACCESS_MANIFEST } from "../../lib/access-manifest.js";
import { teardownAuthzHarness } from "./authz-harness.js";
import { ask, buildWholeApp, connectAssistant, keepRows, type Assistant, type KeptRows } from "./closed-project-app.js";
import { exampleWorld, type ExampleWorld } from "./closed-project-example-world.js";

// Read once, when the file storage is loaded.
vi.hoisted(() => {
  process.env["LOCAL_UPLOAD_DIR"] = `/tmp/tellzm-guest-creates-${process.pid}`;
});

let app: FastifyInstance;
let w: ExampleWorld & { plainPageId: string; draftTemplateId: string; keyId: string };
let kept: KeptRows;
beforeAll(async () => {
  ({ app } = await buildWholeApp());
  const world = await exampleWorld();
  const { workspaceId, gina } = world;
  // What a guest can reach best: a page outside projects, an app for guests, a draft template and an API of their own
  // (from the time before they became a guest).
  const page = await prisma.page.create({ data: { workspaceId, title: "Canteen", ownerId: world.olaf.id, status: "published" } });
  await prisma.app.update({ where: { id: world.appId }, data: { useScope: "MEMBERS_AND_GUESTS" } });
  const draftTemplate = await prisma.processInstanceDraftTemplate.create({
    data: { workspaceId, sourceTemplateId: world.a.runTemplateId, name: "Usual", values: {}, createdById: gina.id },
  });
  await prisma.processInstanceDraft.update({ where: { id: world.a.draftId }, data: { createdById: gina.id } });
  await prisma.dataTableApi.update({ where: { id: world.dataApiId }, data: { createdById: gina.id } });
  const key = await prisma.dataTableApiKey.create({ data: { apiId: world.dataApiId, keyHash: `h-${workspaceId}`, keyPrefix: "dtk_", createdById: gina.id } });
  w = { ...world, plainPageId: page.id, draftTemplateId: draftTemplate.id, keyId: key.id };
  kept = await keepRows();
});
afterAll(async () => {
  await kept.drop();
  await app.close();
  await teardownAuthzHarness();
});
beforeEach(() => kept.restore());

type Ids = Record<string, string>;
type Example = { ids?: Ids; body?: object; /** Where the refusal does not say that the thing exists. */ status?: 404 };

const named = { name: "New" };
const colored = { name: "New", color: "#ff0000" };
const dataApi = () => ({ name: "New", accessMode: "authenticated", exposedFieldIds: [w.titleFieldId], queryableFieldIds: [] });
const template = () => ({ templateId: w.a.runTemplateId });
const draft = () => ({ draftId: w.a.draftId, version: "1" });

/** Every request that makes or changes something of the workspace and names no right of a role. */
const REFUSED: Record<string, () => Example> = {
  "POST /workspaces/:workspaceId/tags": () => ({ body: colored }),
  "DELETE /tags/:tagId": () => ({ ids: { tagId: w.tagId } }),
  "POST /workspaces/:workspaceId/pages": () => ({ body: { title: "New" } }),
  "POST /pages/:pageId/duplicate": () => ({ ids: { pageId: w.plainPageId } }),
  "POST /workspaces/:workspaceId/whiteboards-library": () => ({ body: { title: "New" } }),
  "POST /workspaces/:workspaceId/diagrams-library": () => ({ body: { title: "New" } }),
  "POST /workspaces/:workspaceId/spaces": () => ({ body: { name: "Another", slug: "another" } }),
  "POST /workspaces/:workspaceId/space-templates": () => ({ body: { sourceSpaceId: w.spaceId, name: "New" } }),
  "POST /workspaces/:workspaceId/apps": () => ({ body: colored }),
  "POST /apps/:appId/duplicate": () => ({ ids: { appId: w.appId }, body: named }),
  "POST /workspaces/:workspaceId/sub-calendars": () => ({ body: colored }),
  "POST /workspaces/:workspaceId/integrations": () => ({ body: { provider: "GENERIC_REST", name: "New", config: {} } }),
  "POST /workspaces/:workspaceId/webhook-endpoints": () => ({ body: { ...named, provider: "GENERIC_REST" } }),
  "POST /workspaces/:id/formulas": () => ({ ids: { id: w.workspaceId }, body: { ...named, template: "{{ 1 }}" } }),
  "POST /base-tables/:tableId/apis": () => ({ ids: { tableId: w.tableId }, body: dataApi() }),
  "PATCH /data-table-apis/:id": () => ({ ids: { id: w.dataApiId }, body: named }),
  "DELETE /data-table-apis/:id": () => ({ ids: { id: w.dataApiId } }),
  "POST /data-table-apis/:id/keys": () => ({ ids: { id: w.dataApiId }, body: named }),
  "DELETE /data-table-apis/:id/keys/:keyId": () => ({ ids: { id: w.dataApiId, keyId: w.keyId } }),
  "POST /data-table-apis/:id/cache/purge": () => ({ ids: { id: w.dataApiId }, status: 404 }),
  "POST /workspaces/:workspaceId/templates/:templateId/draft/new": () => ({ ids: template() }),
  "POST /workspaces/:workspaceId/templates/:templateId/draft/save-as-template": () => ({ ids: template(), body: named }),
  "POST /workspaces/:workspaceId/templates/:templateId/draft-templates/:dtId/instantiate": () => ({ ids: { ...template(), dtId: w.draftTemplateId } }),
  "DELETE /workspaces/:workspaceId/draft-templates/:dtId": () => ({ ids: { dtId: w.draftTemplateId } }),
  "PATCH /drafts/:draftId/fields": () => ({ ids: draft(), body: { updates: [{ stageRef: "start", fieldKey: "wish", value: "New" }] } }),
  "DELETE /drafts/:draftId": () => ({ ids: draft() }),
  "POST /drafts/:draftId/submit": () => ({ ids: draft() }),
  "POST /drafts/:draftId/transfer-to/:targetTemplateId": () => ({ ids: { ...draft(), targetTemplateId: w.b.runTemplateId } }),
  "POST /drafts/:draftId/revisions/:version/restore": () => ({ ids: draft() }),
  "PATCH /drafts/:draftId/revisions/:version/note": () => ({ ids: draft(), body: { note: "New" } }),
};

/** Requests to a workspace without a right in the manifest that a guest may make, or that somebody else already refuses. */
const NOT_ASKED: Record<string, string> = {
  "POST /workspaces/:workspaceId/leave": "their own membership",
  "POST /workspaces/:workspaceId/uploads": "the file of an answer to a form; it shows nowhere by itself",
  "POST /workspaces/:workspaceId/pages/search/advanced": "reads",
  "POST /workspaces/:workspaceId/pages/import": "not built, answers 501 to everybody",
  "POST /workspaces/:workspaceId/permissions": "admins only, see the tests of permissions",
  "POST /workspaces/:workspaceId/duplicate": "admins only, see the tests of duplicating a workspace",
  "POST /workspaces/:workspaceId/notification-rules/:typeKey/test": "a message to themselves",
};

const urlOf = (route: string, ids: Ids = {}): string =>
  route.split(" ")[1]!.replace(/:(\w+)/g, (_all, name: string) => ids[name] ?? (name === "workspaceId" ? w.workspaceId : `no-${name}`));

describe("a guest is refused, and nothing is changed", () => {
  it.each(Object.keys(REFUSED))("%s", async (route) => {
    const { ids, body, status = 403 } = REFUSED[route]!();
    const answer = await ask(app, w.gina, { method: route.split(" ")[0]!, url: urlOf(route, ids), ...(body ? { body } : {}) });
    expect(answer.status, answer.body).toBe(status);
    expect(await kept.changed(), "changed tables").toEqual([]);
  });

  it("no other request makes something in a workspace without naming who may", () => {
    const unnamed = Object.entries(ACCESS_MANIFEST)
      .filter(([route, entry]) => /^POST \/workspaces\/:(workspaceId|id)\//.test(route) && !entry.right)
      .map(([route]) => route);
    expect(unnamed.filter((route) => !(route in REFUSED) && !(route in NOT_ASKED))).toEqual([]);
  });
});

describe("the assistant of a guest whose role lets them connect one", () => {
  let assistant: Assistant;
  beforeEach(async () => {
    const { id, capabilities } = await prisma.workspaceRole.findUniqueOrThrow({ where: { id: w.gina.roleId! } });
    await prisma.workspaceRole.update({ where: { id }, data: { capabilities: { ...(capabilities as object), use_mcp_tools: true } } });
    assistant = await connectAssistant(w.gina, w.workspaceId, w.connections.gina);
    return () => assistant.close();
  });

  it.each<[string, () => Record<string, unknown>]>([
    ["create_page", () => ({ title: "New" })],
    ["duplicate_page", () => ({ pageId: w.plainPageId })],
    ["create_whiteboard_in_library", () => ({ title: "New" })],
    ["create_diagram_in_library", () => ({ title: "New" })],
    ["create_space", () => ({ name: "Another" })],
    ["duplicate_app", () => ({ appId: w.appId })],
  ])("%s", async (tool, args) => {
    const answer = await assistant.call(tool, args());
    expect(answer.ok, answer.text).toBe(false);
    expect(answer.text).toMatch(/insufficient permissions|cannot create|guests cannot do this/i);
    expect(await kept.changed(), "changed tables").toEqual(["WorkspaceRole"]);
  });
});
