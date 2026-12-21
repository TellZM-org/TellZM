// 073 — authenticated public-form management routes.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import Fastify from "fastify";
import formsRoutes from "../forms.route.js";

vi.mock("../../services/form.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../services/form.service.js")>();
  return {
    ...actual,
    getFormPublicState: vi.fn(),
    enableFormPublic: vi.fn(),
    disableFormPublic: vi.fn(),
    rotateFormPublicToken: vi.fn(),
  };
});

import * as formService from "../../services/form.service.js";

// The capability check treats only an ACTIVE member of a live workspace as a
// member (spec 078), so the stub row carries that state like a real row does;
// the workspace guard's membership query additionally reads `role`.
type MemberStub = {
  isActive: boolean;
  role: string;
  workspace: { deletedAt: Date | null };
  user: { deletedAt: Date | null };
  workspaceRole: { id: string; name: string; capabilities: Record<string, unknown> } | null;
} | null;

const publicState = {
  enabled: true,
  published: true,
  publicUrl: "https://app.example/forms/public/tok_abc",
  dailySubmissionQuota: null,
};

function buildApp(stubs: { member: MemberStub; formWorkspaceId?: string }) {
  const app = Fastify();

  app.decorateRequest("user", null);
  app.addHook("preHandler", async (request) => {
    const u = request.headers["x-test-user"];
    if (typeof u === "string" && u) {
      (request as unknown as { user: { id: string } }).user = { id: u };
    }
  });

  const prismaStub = {
    workspaceMember: {
      findUnique: async () => stubs.member,
    },
    teamMember: {
      findMany: async () => [],
    },
    workspace: {
      findUnique: async () => ({ companyId: "co1" }),
      // The capability resolver reads the LIVE workspace row with findFirst
      // (deletedAt: null) since the 078 review round.
      findFirst: async () => ({ companyId: "co1" }),
    },
    companyMember: {
      findMany: async () => [],
    },
    form: {
      findUnique: async () => ({
        workspaceId: stubs.formWorkspaceId ?? "ws1",
        // resolveForm (lib/workspace-guard.ts) reads the row's deletedAt: a
        // stub without `deletedAt: null` looks soft-deleted and 404s.
        deletedAt: null,
      }),
      findFirst: async () => null,
    },
  };
  app.decorate("prisma", prismaStub as never);
  app.decorate("redis", null as never);
  app.register(formsRoutes);
  return app;
}

const editorMember: MemberStub = {
  isActive: true,
  role: "MEMBER",
  workspace: { deletedAt: null },
  user: { deletedAt: null },
  workspaceRole: {
    id: "role-editor",
    name: "Editor",
    capabilities: { edit_forms: true },
  },
};

describe("POST /forms/:formId/public/enable", () => {
  beforeEach(() => {
    vi.mocked(formService.enableFormPublic).mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns 401 without auth", async () => {
    const app = buildApp({ member: editorMember });
    await app.ready();
    const r = await app.inject({ method: "POST", url: "/forms/frm1/public/enable" });
    expect(r.statusCode).toBe(401);
    await app.close();
  });

  it("returns 200 FormPublicStateDTO on success", async () => {
    vi.mocked(formService.enableFormPublic).mockResolvedValue({ data: publicState });
    const app = buildApp({ member: editorMember });
    await app.ready();
    const r = await app.inject({
      method: "POST",
      url: "/forms/frm1/public/enable",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json().data).toEqual(publicState);
    expect(formService.enableFormPublic).toHaveBeenCalledWith(expect.anything(), "frm1");
    await app.close();
  });

  it("returns 409 when form is not published", async () => {
    vi.mocked(formService.enableFormPublic).mockResolvedValue({
      error: "FORM_NOT_PUBLISHED",
      message: "Publish the form before enabling public submissions",
    });
    const app = buildApp({ member: editorMember });
    await app.ready();
    const r = await app.inject({
      method: "POST",
      url: "/forms/frm1/public/enable",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe("FORM_NOT_PUBLISHED");
    await app.close();
  });
});

describe("public management — disable, rotate, read", () => {
  beforeEach(() => {
    vi.mocked(formService.getFormPublicState).mockReset();
    vi.mocked(formService.disableFormPublic).mockReset();
    vi.mocked(formService.rotateFormPublicToken).mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("POST disable and rotate return 200 with FormPublicStateDTO", async () => {
    vi.mocked(formService.disableFormPublic).mockResolvedValue({
      data: { ...publicState, enabled: false },
    });
    vi.mocked(formService.rotateFormPublicToken).mockResolvedValue({
      data: { ...publicState, publicUrl: "https://app.example/forms/public/newtok" },
    });

    const app = buildApp({ member: editorMember });
    await app.ready();

    const disable = await app.inject({
      method: "POST",
      url: "/forms/frm1/public/disable",
      headers: { "x-test-user": "u1" },
    });
    expect(disable.statusCode).toBe(200);
    expect(disable.json().data.enabled).toBe(false);

    const rotate = await app.inject({
      method: "POST",
      url: "/forms/frm1/public/rotate",
      headers: { "x-test-user": "u1" },
    });
    expect(rotate.statusCode).toBe(200);
    expect(rotate.json().data.publicUrl).toContain("newtok");

    await app.close();
  });

  it("GET /forms/:formId/public returns 200 FormPublicStateDTO", async () => {
    vi.mocked(formService.getFormPublicState).mockResolvedValue({ data: publicState });
    const app = buildApp({ member: editorMember });
    await app.ready();
    const r = await app.inject({
      method: "GET",
      url: "/forms/frm1/public",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json().data).toEqual(publicState);
    expect(formService.getFormPublicState).toHaveBeenCalledWith(expect.anything(), "frm1");
    await app.close();
  });
});
