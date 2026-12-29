/**
 * Owner decision, 2026-12-20: the view rights of forms, reports, processes, routines and formulas reach the whole
 * workspace or nothing. A role is stored and shown so; "own" or "team" of one of them means "workspace".
 */
import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { BUILT_IN_ROLE_DEFAULTS, WORKSPACE_OR_NONE_CAPABILITIES } from "@axon/shared-types";

vi.mock("../../edition/entitlements.js", () => ({ scheduleSeatSync: vi.fn() }));
vi.mock("../page/live/access-notify.js", () => ({ notifyUserAccessChanged: vi.fn() }));

import { createRole, listRoles } from "../role.service.js";

const row = (capabilities: Record<string, unknown>) => ({
  id: "r1", workspaceId: "w1", name: "Readers", description: null, isBuiltIn: false, capabilities,
  _count: { members: 0, teams: 0 }, createdAt: new Date(0), updatedAt: new Date(0),
});

// Who may give what is tested in role-limits.test.ts.
vi.mock("../role-limits.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../role-limits.js")>()),
  refuseStrongerRole: async () => null,
  reachOfRoles: async () => [{ mayGive: true, mayTake: true }],
}));

describe("whole-workspace view rights", () => {
  it("a role saved with Team or Own for them is stored with Workspace; other rights keep their scope", async () => {
    const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "r1", ...data }));
    const prisma = {
      workspaceRole: { count: vi.fn(async () => 0), findUnique: vi.fn(async () => null), create },
      permissionAuditLog: { create: vi.fn(async () => ({})) },
    } as unknown as PrismaClient;
    await createRole(prisma, "w1", { name: "Readers", capabilities: { view_forms: "team", view_reports: "own", view_processes: "none", edit_forms: "own" } } as never, "u1");
    const stored = create.mock.calls[0]![0].data.capabilities as Record<string, unknown>;
    expect(stored).toMatchObject({ view_forms: "workspace", view_reports: "workspace", view_processes: "none", edit_forms: "own" });
  });

  it("a role stored earlier with Team is shown with Workspace", async () => {
    const prisma = {
      workspaceRole: { findMany: vi.fn(async () => [row({ view_routines: "team", view_formulas: "own", manage_routines: "own" })]) },
    } as unknown as PrismaClient;
    const { data } = await listRoles(prisma, "w1", "u1");
    expect(data[0]!.capabilities).toMatchObject({ view_routines: "workspace", view_formulas: "workspace", manage_routines: "own" });
  });

  it("no built-in role holds Own or Team for them", () => {
    for (const [role, def] of Object.entries(BUILT_IN_ROLE_DEFAULTS)) {
      const caps = def.capabilities as Record<string, unknown>;
      for (const cap of WORKSPACE_OR_NONE_CAPABILITIES) {
        // A guest fills in the forms that are shared with them: "own" stands for that, and nothing asks how far it reaches.
        if (role === "GUEST" && cap === "submit_forms") continue;
        expect(["none", "workspace", true, false, undefined], `${role}.${cap}`).toContain(caps[cap]);
      }
    }
  });
});
