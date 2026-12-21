/**
 * Tests for assertCanAssignTo — the validator that gates the
 * `assignedToCompanyId` value on the five top-level workspace assets.
 *
 * Allowed values: null, the workspace's owner Company, or any Company
 * that holds an active CompanyAccessGrant for this workspace. The grant
 * lookup is wrapped in a try/catch so the helper still works during the
 * Phase B → Phase C transition where the grant table doesn't exist yet.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { assertCanAssignTo, AssignmentNotAuthorizedError } from "../asset-assignment.service.js";

describe("assertCanAssignTo", () => {
  let ownerCompanyId: string;
  let agencyCompanyId: string;
  let workspaceId: string;

  beforeEach(async () => {
    await prisma.company.deleteMany({});
    const owner = await prisma.company.create({ data: { name: "Owner", slug: `owner-${Math.random().toString(36).slice(2, 8)}` } });
    const agency = await prisma.company.create({ data: { name: "Agency", slug: `agency-${Math.random().toString(36).slice(2, 8)}` } });
    ownerCompanyId = owner.id;
    agencyCompanyId = agency.id;
    const ws = await prisma.workspace.create({
      data: { name: "WS", slug: `ws-${Math.random().toString(36).slice(2, 8)}`, companyId: owner.id, updatedAt: new Date() },
    });
    workspaceId = ws.id;
  });

  it("permits null (unassigned)", async () => {
    await expect(assertCanAssignTo(prisma, workspaceId, null)).resolves.toBeUndefined();
  });

  it("permits the workspace's owner Company", async () => {
    await expect(assertCanAssignTo(prisma, workspaceId, ownerCompanyId)).resolves.toBeUndefined();
  });

  it("rejects a Company without an active grant", async () => {
    await expect(assertCanAssignTo(prisma, workspaceId, agencyCompanyId)).rejects.toBeInstanceOf(AssignmentNotAuthorizedError);
  });

  it("rejects when the workspace doesn't exist", async () => {
    await expect(assertCanAssignTo(prisma, "no-such-ws", ownerCompanyId)).rejects.toBeInstanceOf(AssignmentNotAuthorizedError);
  });
});
