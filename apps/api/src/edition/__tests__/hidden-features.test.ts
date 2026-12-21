/**
 * Spec 081 T080 — hidden features in the community edition.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import adminAuthPlugin from "../../plugins/admin-auth.plugin.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import { registerRoutes } from "../../routes/register-routes.js";
import hiddenRoutesPlugin from "../hidden-routes.plugin.js";
import {
  HIDDEN_FEATURES,
} from "../hidden-features.js";
import { resetEditionForTests, setEditionPorts } from "../registry.js";
import { collectDomainToolDefinitions } from "../../services/mcp/tool-registry.js";
import type { ToolContext } from "../../services/mcp/tools/types.js";
import { loadEdition, resetLoadedEditionForTests } from "../load.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");
/** The list is part of the release scripts, which are not published. */
const releasedPath = path.join(repoRoot, "oss/released-features.json");

function parseReleasedKeys(): string[] {
  const raw = JSON.parse(
    readFileSync(releasedPath, "utf8"),
  ) as { released: string[] };
  return raw.released;
}

function parseWebHiddenKeys(): string[] {
  const source = readFileSync(
    path.join(repoRoot, "apps/web/src/edition/hidden-features.ts"),
    "utf8",
  );
  const keys: string[] = [];
  for (const match of source.matchAll(/^ {2}"([a-z_]+)",$/gm)) {
    if (match[1]) keys.push(match[1]);
  }
  return keys;
}

function stubToolContext(): ToolContext {
  return {
    prisma,
    connection: {
      id: "c1",
      userId: "u1",
      workspaceId: "w1",
      oauthClientId: "oc1",
      scopes: ["tasks.read", "tasks.write", "pages.read", "pages.write"],
      accessTokenHash: "h",
      refreshTokenHash: "r",
      accessTokenExpiresAt: new Date(),
      refreshTokenExpiresAt: null,
      revokedAt: null,
      lastUsedAt: null,
      label: null,
      resourceFilter: null,
      workspacePolicyMode: null,
      workspacePolicyIds: [],
      revokedTools: [],
      toolProfile: null,
      createdAt: new Date(),
      oauthClient: { vendor: "test", name: "Test" },
    },
    socketService: null,
  };
}

let app: FastifyInstance;
let collectedRoutes: Set<string>;

beforeAll(async () => {
  resetLoadedEditionForTests();
  await loadEdition();
  collectedRoutes = new Set();
  app = Fastify({ logger: false });
  app.addHook("onRoute", (routeOptions) => {
    if (routeOptions.method === "HEAD") return;
    const url = routeOptions.url;
    if (url === undefined || url === "*") return;
    const methods = Array.isArray(routeOptions.method) ? routeOptions.method : [routeOptions.method];
    for (const method of methods) {
      collectedRoutes.add(`${method} ${url}`);
    }
  });
  await app.register(hiddenRoutesPlugin);
  await app.register(adminAuthPlugin);
  await app.register(permissionPlugin);
  await registerRoutes(app);
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

describe("hidden feature catalogue", () => {
  it("API and web share the same feature keys", () => {
    const api = HIDDEN_FEATURES.map((f) => f.key).sort();
    const web = parseWebHiddenKeys().sort();
    expect(web).toEqual(api);
  });

  it.skipIf(!existsSync(releasedPath))("no released key may stay hidden (FR-045)", () => {
    const released = new Set(parseReleasedKeys());
    const hidden = new Set(HIDDEN_FEATURES.map((f) => f.key));
    for (const key of released) {
      expect(hidden.has(key), `released feature "${key}" is still hidden`).toBe(false);
    }
  });

  it("every listed route is registered on the API", () => {
    const missing: string[] = [];
    for (const feature of HIDDEN_FEATURES) {
      for (const route of feature.routes) {
        if (!collectedRoutes.has(route)) missing.push(route);
      }
    }
    expect(missing, `stale hidden routes: ${missing.join(", ")}`).toEqual([]);
  });

  it("every listed MCP tool exists in the registry", () => {
    const names = new Set(collectDomainToolDefinitions(stubToolContext()).map((t) => t.name));
    const missing: string[] = [];
    for (const feature of HIDDEN_FEATURES) {
      for (const tool of feature.mcpTools) {
        if (!names.has(tool)) missing.push(tool);
      }
    }
    expect(missing, `stale hidden tools: ${missing.join(", ")}`).toEqual([]);
  });
});

describe("community installation hides routes", () => {
  beforeEach(() => {
    resetEditionForTests();
  });

  const sampleWorkspaceId = "00000000-0000-4000-8000-000000000099";
  const sampleTaskId = "00000000-0000-4000-8000-000000000001";
  const samplePageId = "00000000-0000-4000-8000-000000000002";

  const routeSamples: Record<string, string> = {
    "GET /workspaces/:workspaceId/recurring": `/workspaces/${sampleWorkspaceId}/recurring`,
    "POST /tasks/:taskId/recurring": `/tasks/${sampleTaskId}/recurring`,
    "GET /templates/gallery": "/templates/gallery",
    "POST /workspaces/:workspaceId/publish": `/workspaces/${sampleWorkspaceId}/publish`,
    "GET /workspaces/:workspaceId/domains": `/workspaces/${sampleWorkspaceId}/domains`,
    "GET /workspaces/:workspaceId/portals": `/workspaces/${sampleWorkspaceId}/portals`,
    "GET /pages/:pageId/automations": `/pages/${samplePageId}/automations`,
    "GET /workspaces/:workspaceId/page-schedules": `/workspaces/${sampleWorkspaceId}/page-schedules`,
    "GET /public/:workspaceSlug/:pageSlug": "/public/ws-slug/my-page",
    "GET /workspaces/:workspaceId/form-process-instances/:instanceId/document.pdf": `/workspaces/${sampleWorkspaceId}/form-process-instances/${sampleTaskId}/document.pdf`,
  };

  for (const feature of HIDDEN_FEATURES) {
    for (const route of feature.routes) {
      const url = routeSamples[route] ?? inferUrl(route);
      it(`${route} → 404 without auth on community`, async () => {
        const [method] = route.split(" ");
        const res = await app.inject({
          method: method as "DELETE" | "GET" | "PATCH" | "POST",
          url,
        });
        expect(res.statusCode).toBe(404);
        const body = res.json() as { success: boolean; error?: { code: string } };
        expect(body.success).toBe(false);
        expect(body.error?.code).toBe("NOT_FOUND");
      });
    }
  }
});

function inferUrl(route: string): string {
  const pattern = route.split(" ")[1] ?? route;
  return pattern
    .replace(":workspaceId", "00000000-0000-4000-8000-000000000099")
    .replace(":taskId", "00000000-0000-4000-8000-000000000001")
    .replace(":templateId", "00000000-0000-4000-8000-000000000003")
    .replace(":pageId", "00000000-0000-4000-8000-000000000002")
    .replace(":instanceId", "00000000-0000-4000-8000-000000000004")
    .replace(":automationId", "00000000-0000-4000-8000-000000000005")
    .replace(":scheduleId", "00000000-0000-4000-8000-000000000006")
    .replace(":domainId", "00000000-0000-4000-8000-000000000007")
    .replace(":portalId", "00000000-0000-4000-8000-000000000008")
    .replace(":guestId", "00000000-0000-4000-8000-000000000009")
    .replace(":componentId", "00000000-0000-4000-8000-000000000010")
    .replace(":id", "00000000-0000-4000-8000-000000000011")
    .replace(":workspaceSlug", "demo-ws")
    .replace(":pageSlug", "demo-page");
}

describe("HEAD", () => {
  it("is hidden where GET is", async () => {
    resetEditionForTests();
    expect((await app.inject({ method: "HEAD", url: "/templates/gallery" })).statusCode).toBe(404);
  });
});

describe("cloud installation keeps routes visible", () => {
  beforeEach(() => {
    resetEditionForTests();
    setEditionPorts(
      {
        companies: {
          companyLimit: () => null,
          createsCompanyForNewUser: () => true,
        },
      },
      "ee",
    );
  });

  it("GET /workspaces/:workspaceId/recurring is not hidden (answers 401 not 404 when anonymous)", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/workspaces/00000000-0000-4000-8000-000000000099/recurring",
    });
    expect(res.statusCode).not.toBe(404);
    expect(res.statusCode).toBe(401);
  });

  it("GET /templates/gallery is not hidden", async () => {
    const res = await app.inject({ method: "GET", url: "/templates/gallery" });
    expect(res.statusCode).not.toBe(404);
    expect(res.statusCode).toBe(401);
  });
});
