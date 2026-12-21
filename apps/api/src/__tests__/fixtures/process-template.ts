/**
 * Example Studio equipment-loan fixture — TypeScript loader + seeder.
 *
 * The graph lives at ./process-template.json (invented data; see _meta). Engine
 * acceptance tests use this template's node/edge shape so they exercise the
 * same DAG patterns as production form-process templates.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import type { PrismaClient, Prisma } from "@prisma/client";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE_PATH = resolve(__dirname, "./process-template.json");

export type ProcessFixture = {
  _meta: {
    extractedAt: string;
    sourceTemplateId: string;
    sourceWorkspace: string;
    sourceWorkspaceId: string;
    specVersion: string;
    doNotEdit: string;
  };
  masterTable: { id: string; name: string; primaryFieldKey: string };
  template: {
    id: string;
    name: string;
    nameAr: string | null;
    description: string | null;
    descriptionAr: string | null;
    status: string;
    triggerFormRef: string;
    masterTableId: string;
    slaHours: number;
    nodes: Array<Record<string, unknown>>;
    edges: Array<Record<string, unknown>>;
    nameTemplate: string | null;
    slaPolicy: unknown;
  };
  forms: Array<{
    id: string;
    name: string;
    workspaceId: string;
    tableId: string;
    fields: Array<Record<string, unknown>>;
    layout: Array<Record<string, unknown>>;
    slug: string;
    status: string;
    defaultLanguage: string;
  }>;
};

export function loadProcessFixture(): ProcessFixture {
  return JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as ProcessFixture;
}

/**
 * Stable IDs we use across tests. Anchored to the fixture so tests can
 * reference them without re-reading the JSON every time.
 */
export const WA_IDS = {
  user: "test-user-fixture",
  workspace: "test-ws-example-studio",
  masterTable: "process-master-table",
  // Template + forms keep their fixture IDs so node.formId references resolve.
  template: "process-template",
} as const;

export type ProcessSeedResult = {
  userId: string;
  workspaceId: string;
  masterTableId: string;
  primaryFieldId: string;
  templateId: string;
  formByRef: Map<string, string>; // node.ref → Form.id (stripped of fixture's prod IDs)
};

/**
 * Seed the sample template + its 7 trigger forms + master table into the test DB.
 * Returns stable IDs the calling test can use to drive the engine.
 *
 * Idempotent within a single test invocation (truncated by resetDb between).
 * The fixture's prod IDs are remapped to short stable IDs to keep tests
 * readable and decoupled from the source workspace.
 */
export async function seedProcessFixture(prisma: PrismaClient): Promise<ProcessSeedResult> {
  const fixture = loadProcessFixture();

  // 1. User + workspace
  await prisma.user.create({
    data: {
      id: WA_IDS.user,
      clerkId: "clerk_test_user",
      email: "fixture-user@test.local",
      name: "Fixture User",
      updatedAt: new Date(),
    },
  });
  const co = await prisma.company.create({
    data: { name: "Example Studio Co", slug: `ex-studio-co-${Math.random().toString(36).slice(2, 10)}` },
  });
  await prisma.workspace.create({
    data: {
      id: WA_IDS.workspace,
      name: "Example Studio Test",
      slug: "test-example-studio",
      companyId: co.id,
      updatedAt: new Date(),
    },
  });
  await prisma.workspaceMember.create({
    data: {
      workspaceId: WA_IDS.workspace,
      userId: WA_IDS.user,
      role: "OWNER",
    },
  });

  // Owner-resolver roles. The sample template's nodes use ownerResolver.type=role
  // and reference these roleKeys. The validator (template.service.validateSpec)
  // looks them up via WorkspaceRole.name == roleKey.
  const roleKeys = Array.from(new Set(
    fixture.template.nodes
      .map((n) => (n["ownerResolver"] as { type?: string; roleKey?: string } | undefined))
      .filter((or): or is { type: string; roleKey: string } => or?.type === "role" && !!or.roleKey)
      .map((or) => or.roleKey)
  ));
  for (const roleKey of roleKeys) {
    const role = await prisma.workspaceRole.create({
      data: {
        workspaceId: WA_IDS.workspace,
        name: roleKey,
        capabilities: {} as Prisma.InputJsonValue,
        updatedAt: new Date(),
      },
    });
    // Attach the test user so resolveOwner can return them.
    await prisma.workspaceRoleMember.create({
      data: {
        workspaceId: WA_IDS.workspace,
        roleId: role.id,
        userId: WA_IDS.user,
      },
    });
  }

  // 2. Master table + a Name field that nameTemplate writes to
  await prisma.baseTable.create({
    data: {
      id: WA_IDS.masterTable,
      workspaceId: WA_IDS.workspace,
      name: fixture.masterTable.name,
      createdById: WA_IDS.user,
      updatedAt: new Date(),
    },
  });
  const nameField = await prisma.baseField.create({
    data: {
      tableId: WA_IDS.masterTable,
      name: "Name",
      type: "text",
      config: {} as Prisma.InputJsonValue,
      position: 0,
      isPrimary: true,
      updatedAt: new Date(),
    },
  });
  await prisma.baseTable.update({
    where: { id: WA_IDS.masterTable },
    data: { primaryFieldId: nameField.id },
  });

  // 3. Forms — short stable IDs, ref → newId mapping
  const formByRef = new Map<string, string>();
  for (const node of fixture.template.nodes) {
    const oldFormId = node["formId"] as string;
    const ref = node["ref"] as string;
    const newId = `process-form-${ref}`;
    formByRef.set(ref, newId);
    const form = fixture.forms.find((f) => f.id === oldFormId);
    if (!form) throw new Error(`Fixture inconsistent: node ${ref} references missing form ${oldFormId}`);
    await prisma.form.create({
      data: {
        id: newId,
        workspaceId: WA_IDS.workspace,
        name: form.name,
        tableId: WA_IDS.masterTable,
        fields: form.fields as unknown as Prisma.InputJsonValue,
        fieldMappings: [] as unknown as Prisma.InputJsonValue,
        layout: form.layout as unknown as Prisma.InputJsonValue,
        slug: form.slug,
        status: "published",
        createdById: WA_IDS.user,
        updatedAt: new Date(),
      },
    });
  }

  // 4. Template — node[].formId remapped to the new IDs we just minted
  const remappedNodes = fixture.template.nodes.map((n) => ({
    ...n,
    formId: formByRef.get(n["ref"] as string),
  }));
  const triggerFormRef = fixture.template.triggerFormRef;
  const triggerFormId = formByRef.get(triggerFormRef);
  if (!triggerFormId) throw new Error(`Fixture inconsistent: triggerFormRef ${triggerFormRef} not in nodes`);

  await prisma.formProcessTemplate.create({
    data: {
      id: WA_IDS.template,
      workspaceId: WA_IDS.workspace,
      name: fixture.template.name,
      nameAr: fixture.template.nameAr,
      description: fixture.template.description,
      status: fixture.template.status,
      triggerFormId,
      triggerFormRef,
      masterTableId: WA_IDS.masterTable,
      slaHours: fixture.template.slaHours,
      nodes: remappedNodes as unknown as Prisma.InputJsonValue,
      edges: fixture.template.edges as unknown as Prisma.InputJsonValue,
      nameTemplate: fixture.template.nameTemplate,
      createdById: WA_IDS.user,
      updatedAt: new Date(),
    },
  });

  return {
    userId: WA_IDS.user,
    workspaceId: WA_IDS.workspace,
    masterTableId: WA_IDS.masterTable,
    primaryFieldId: nameField.id,
    templateId: WA_IDS.template,
    formByRef,
  };
}
