import { describe, it, expect, beforeEach } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import {
  createFormula,
  updateFormula,
  deriveDataDependenciesFromTemplate,
  deriveReadsPlatformData,
} from "../formula.service.js";

let userId = "";
let wsId = "";
let tableId = "";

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

beforeEach(async () => {
  await prisma.formulaVersion.deleteMany({});
  await prisma.formulaExecutionLog.deleteMany({});
  await prisma.formula.deleteMany({});
  await prisma.baseTable.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspaceRole.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});

  userId = (
    await prisma.user.create({
      data: { clerkId: "formula_svc_user", email: "svc@example.com", name: "Svc User" },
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
    data: { workspaceId: wsId, userId, role: "OWNER", isActive: true },
  });

  await assignRole(userId, {
    view_formulas: "workspace",
    create_formulas: true,
    edit_formulas: "workspace",
    delete_formulas: "workspace",
  });

  const table = await prisma.baseTable.create({
    data: { workspaceId: wsId, name: "Orders", createdById: userId },
  });
  tableId = table.id;
});

describe("deriveDataDependenciesFromTemplate", () => {
  it("parses JSON comment declarations", () => {
    const template = `{# axon:data [{"alias":"orders","tableId":"${tableId}"}] #}\nHello {{ name }}`;
    const deps = deriveDataDependenciesFromTemplate(template);
    expect(deps).toHaveLength(1);
    expect(deps[0]?.alias).toBe("orders");
    expect(deps[0]?.tableId).toBe(tableId);
    expect(deriveReadsPlatformData(template)).toBe(true);
  });

  it("returns empty for pure templates", () => {
    expect(deriveReadsPlatformData("Hello {{ name }}")).toBe(false);
    expect(deriveDataDependenciesFromTemplate("Hello {{ name }}")).toEqual([]);
  });
});

describe("createFormula + updateFormula versioning", () => {
  it("creates v1 and derives readsPlatformData from template", async () => {
    const template = `{# axon:data alias=rows tableId=${tableId} #}\n{{ rows | length }}`;
    const created = await createFormula(prisma, userId, wsId, {
      name: "Order count",
      template,
      declaredInputs: [{ key: "ignored", type: "string", required: false }],
    });
    expect("data" in created).toBe(true);
    if (!("data" in created)) return;

    expect(created.data.currentVersion).toBe(1);
    expect(created.data.readsPlatformData).toBe(true);
    expect(created.data.dataDependencies?.[0]?.alias).toBe("rows");

    const versions = await prisma.formulaVersion.findMany({
      where: { formulaId: created.data.id },
    });
    expect(versions).toHaveLength(1);
    expect(versions[0]?.version).toBe(1);
  });

  it("bumps version only when template or declared inputs change — not description", async () => {
    const created = await createFormula(prisma, userId, wsId, {
      name: "Greeting",
      template: "Hello {{ name }}",
      declaredInputs: [{ key: "name", type: "string", required: true }],
    });
    expect("data" in created).toBe(true);
    if (!("data" in created)) return;

    const descOnly = await updateFormula(prisma, userId, created.data.id, {
      description: "Updated description",
    });
    expect("data" in descOnly).toBe(true);
    if (!("data" in descOnly)) return;
    expect(descOnly.data.currentVersion).toBe(1);

    const templateChange = await updateFormula(prisma, userId, created.data.id, {
      template: "Hi {{ name }}",
    });
    expect("data" in templateChange).toBe(true);
    if (!("data" in templateChange)) return;
    expect(templateChange.data.currentVersion).toBe(2);

    const versions = await prisma.formulaVersion.findMany({
      where: { formulaId: created.data.id },
      orderBy: { version: "asc" },
    });
    expect(versions.map((v: { version: number }) => v.version)).toEqual([1, 2]);
  });
});
