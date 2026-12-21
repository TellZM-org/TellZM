import { describe, it, expect, beforeEach } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { isServiceError } from "../../../lib/service-result.js";
import {
  issueKey,
  listKeys,
  revokeKey,
  verifyBearer,
} from "../formula-api-key.service.js";
import { generateToken } from "../../data-table-api/keygen.js";

let editorId = "";
let viewerId = "";
let outsiderId = "";
let wsId = "";

async function assignRole(
  memberUserId: string,
  capabilities: Record<string, unknown>,
): Promise<void> {
  const role = await prisma.workspaceRole.create({
    data: {
      workspaceId: wsId,
      name: `role-${memberUserId.slice(0, 6)}-${Date.now()}`,
      capabilities: capabilities as Prisma.InputJsonValue,
    },
  });
  await prisma.workspaceMember.update({
    where: { workspaceId_userId: { workspaceId: wsId, userId: memberUserId } },
    data: { roleId: role.id },
  });
}

async function createFormula(): Promise<string> {
  const row = await prisma.formula.create({
    data: {
      workspaceId: wsId,
      name: "Key test",
      slug: `key-${Date.now()}`,
      template: "ok",
      declaredInputs: [],
      status: "published",
      accessMode: "authenticated",
      token: generateToken(),
      ownerId: editorId,
      createdById: editorId,
    },
  });
  return row.id;
}

beforeEach(async () => {
  await prisma.formulaApiKey.deleteMany({});
  await prisma.formulaVersion.deleteMany({});
  await prisma.formula.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspaceRole.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});

  editorId = (
    await prisma.user.create({
      data: { clerkId: "key_editor", email: "editor@example.com", name: "Editor" },
    })
  ).id;
  viewerId = (
    await prisma.user.create({
      data: { clerkId: "key_viewer", email: "viewer@example.com", name: "Viewer" },
    })
  ).id;
  outsiderId = (
    await prisma.user.create({
      data: { clerkId: "key_outsider", email: "outsider@example.com", name: "Outsider" },
    })
  ).id;

  const company = await prisma.company.create({
    data: { name: "Acme", slug: `acme-${Date.now()}` },
  });
  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${Date.now()}`, companyId: company.id },
  });
  wsId = ws.id;

  await prisma.workspaceMember.create({
    data: { workspaceId: wsId, userId: editorId, role: "MEMBER", isActive: true },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: wsId, userId: viewerId, role: "MEMBER", isActive: true },
  });

  await assignRole(editorId, {
    view_formulas: "workspace",
    create_formulas: true,
    edit_formulas: "workspace",
    delete_formulas: "workspace",
  });
  await assignRole(viewerId, {
    view_formulas: "workspace",
    create_formulas: false,
    edit_formulas: "none",
    delete_formulas: "none",
  });
});

describe("formula-api-key.service", () => {
  it("issueKey returns secret once; listKeys never includes hash/secret", async () => {
    const formulaId = await createFormula();

    const issued = await issueKey(prisma, editorId, formulaId, "integration");
    if (isServiceError(issued)) throw new Error("expected issueKey success");
    expect(issued.data.secret).toMatch(/^fmr_/);
    expect(issued.data.name).toBe("integration");

    const listed = await listKeys(prisma, editorId, formulaId);
    if (isServiceError(listed)) throw new Error("expected listKeys success");
    expect(listed.data).toHaveLength(1);
    for (const summary of listed.data) {
      expect(summary).not.toHaveProperty("keyHash");
      expect(summary).not.toHaveProperty("secret");
      expect(summary.keyPrefix).toBeTruthy();
      expect(summary.name).toBe("integration");
    }

    const verified = await verifyBearer(prisma, formulaId, issued.data.secret);
    expect(verified?.keyId).toBe(issued.data.keyId);
  });

  it("revokeKey makes verifyBearer fail immediately", async () => {
    const formulaId = await createFormula();
    const issued = await issueKey(prisma, editorId, formulaId);
    if (isServiceError(issued)) throw new Error("expected issueKey success");

    const revoked = await revokeKey(prisma, editorId, formulaId, issued.data.keyId);
    if (isServiceError(revoked)) throw new Error("expected revokeKey success");
    expect(revoked.data.revokedAt).toBeTruthy();

    const verified = await verifyBearer(prisma, formulaId, issued.data.secret);
    expect(verified).toBeNull();
  });

  it("a key ends with the membership of the person who made it", async () => {
    const formulaId = await createFormula();
    const issued = await issueKey(prisma, editorId, formulaId);
    if (isServiceError(issued)) throw new Error("expected issueKey success");
    await prisma.workspaceMember.deleteMany({ where: { workspaceId: wsId, userId: editorId } });
    expect(await verifyBearer(prisma, formulaId, issued.data.secret)).toBeNull();
  });

  it("view-only member gets FORBIDDEN on issue/list/revoke", async () => {
    const formulaId = await createFormula();
    const issued = await issueKey(prisma, editorId, formulaId);
    if (isServiceError(issued)) throw new Error("expected issueKey success");

    const issueDenied = await issueKey(prisma, viewerId, formulaId);
    expect(isServiceError(issueDenied)).toBe(true);
    if (isServiceError(issueDenied)) expect(issueDenied.error).toBe("FORBIDDEN");

    const listDenied = await listKeys(prisma, viewerId, formulaId);
    expect(isServiceError(listDenied)).toBe(true);
    if (isServiceError(listDenied)) expect(listDenied.error).toBe("FORBIDDEN");

    const revokeDenied = await revokeKey(prisma, viewerId, formulaId, issued.data.keyId);
    expect(isServiceError(revokeDenied)).toBe(true);
    if (isServiceError(revokeDenied)) expect(revokeDenied.error).toBe("FORBIDDEN");
  });

  it("outsider with no workspace access gets NOT_FOUND (existence oracle)", async () => {
    const formulaId = await createFormula();

    const issueDenied = await issueKey(prisma, outsiderId, formulaId);
    expect(isServiceError(issueDenied)).toBe(true);
    if (isServiceError(issueDenied)) expect(issueDenied.error).toBe("NOT_FOUND");

    const listDenied = await listKeys(prisma, outsiderId, formulaId);
    expect(isServiceError(listDenied)).toBe(true);
    if (isServiceError(listDenied)) expect(listDenied.error).toBe("NOT_FOUND");
  });

  it("revokeKey is scoped by formulaId — cannot revoke another formula's key", async () => {
    const formulaA = await createFormula();
    const formulaB = await createFormula();
    const issued = await issueKey(prisma, editorId, formulaA);
    if (isServiceError(issued)) throw new Error("expected issueKey success");

    const wrongScope = await revokeKey(prisma, editorId, formulaB, issued.data.keyId);
    expect(isServiceError(wrongScope)).toBe(true);
    if (isServiceError(wrongScope)) expect(wrongScope.error).toBe("NOT_FOUND");

    const stillValid = await verifyBearer(prisma, formulaA, issued.data.secret);
    expect(stillValid?.keyId).toBe(issued.data.keyId);
  });
});
