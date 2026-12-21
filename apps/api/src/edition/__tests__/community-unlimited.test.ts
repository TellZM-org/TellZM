/**
 * Spec 081 T067: in the community edition nothing is limited and no billing row is ever written, whatever
 * the company row says (one that came from a backup of the cloud may carry a plan and a restriction).
 */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { insertCompany } from "../../services/company-insert.service.js";
import { acceptInvite } from "../../services/invite.service.js";
import { createWorkspace, inviteWorkspaceMember } from "../../services/workspace.service.js";
import type { BillingCapability, BillingResource } from "../ports.js";
import { getPort, resetEditionForTests } from "../registry.js";

// Records, so that a new resource or capability does not compile until it is asked for here.
const RESOURCES: Record<BillingResource, true> = {
  workspace: true, seat: true, project: true, workflow: true, workflowRule: true, integration: true,
  page: true, table: true, space: true, form: true, company: true,
};
const CAPABILITIES: Record<BillingCapability, true> = {
  recurringTasks: true, templateComposition: true, mcp: true, mcpWrite: true, customDomains: true,
  guestPortals: true, sso: true, dataApis: true, pageAutomations: true, outboundWebhooks: true,
};

const person = (name: string) =>
  prisma.user.create({ data: { clerkId: `local_${name}`, email: `${name}@example.test`, name } });

async function seed() {
  const owner = await person("owner");
  const created = await prisma.$transaction((tx) => insertCompany(tx, { name: "Acme", slug: "acme" }, owner.id));
  if ("error" in created) throw new Error(created.error);
  await prisma.company.update({ where: { id: created.data.id }, data: { billingState: "RESTRICTED" } });
  return { owner, companyId: created.data.id };
}

beforeEach(() => resetEditionForTests());

describe("community edition", () => {
  it("has no limit: people, workspaces, projects, pages, tables, rules, runs, storage, assistant calls", async () => {
    const { companyId } = await seed();
    const port = getPort("entitlements");
    const { limits, capabilities, seatCap } = await port.getEntitlements(prisma, { companyId });
    expect(Object.entries(limits).filter(([, value]) => value !== null && value !== true)).toEqual([]);
    expect(Object.entries(capabilities).filter(([, value]) => value !== true)).toEqual([]);
    expect(seatCap).toBeNull();
    expect(await port.getMcpLimits(prisma, "any")).toEqual({
      allowMcpConnections: true,
      maxMcpConnections: null,
      mcpRateLimitPerMinute: null,
      mcpAllowWriteScopes: true,
    });
    for (const resource of Object.keys(RESOURCES) as BillingResource[]) {
      expect(await port.assertCanCreate(prisma, { companyId }, resource, { adding: 1_000_000 }), resource).toEqual({ ok: true });
    }
    for (const capability of Object.keys(CAPABILITIES) as BillingCapability[]) {
      expect(await port.assertCapability(prisma, { companyId }, capability), capability).toEqual({ ok: true });
    }
  });

  it("writes no billing row when workspaces are made and people join", async () => {
    const { owner, companyId } = await seed();
    for (let i = 0; i < 6; i += 1) {
      const workspace = await createWorkspace(prisma, owner.id, { name: `W${i}`, slug: `w-${i}` });
      if ("error" in workspace) throw new Error(workspace.error);
      const guest = await person(`guest${i}`);
      const invited = await inviteWorkspaceMember(prisma, workspace.data.id, { email: guest.email, role: "MEMBER" }, owner.id);
      if (!("data" in invited)) throw new Error(invited.error);
      expect(await acceptInvite(prisma, invited.data.token, { id: guest.id, email: guest.email })).toMatchObject({ ok: true });
    }
    // Counted for this company only: other test files share the database and may write billing rows meanwhile.
    const own = { where: { companyId } };
    const rows = [
      await prisma.subscription.count(own),
      await prisma.billingEvent.count(own),
      await prisma.billingAuditLog.count(own),
      await prisma.planGrant.count(own),
    ];
    expect(rows).toEqual([0, 0, 0, 0]);
  });
});
