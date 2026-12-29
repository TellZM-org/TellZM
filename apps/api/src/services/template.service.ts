import type { PrismaClient, Prisma } from "@prisma/client";
import type { CreateComponentInput, UpdateComponentInput, ReorderComponentsInput } from "@axon/shared-types";
import { detectCycle } from "../lib/template-cycle-detector.js";
import { assertCapability } from "../edition/entitlements.js";
import { isAdministrator } from "./administrators.js";

async function verifyWorkspaceMembership(prisma: PrismaClient, workspaceId: string, userId: string) {
  return prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId }, isActive: true, workspace: { deletedAt: null } },
  });
}

async function verifyTemplateAccess(prisma: PrismaClient, templateId: string, userId: string) {
  const template = await prisma.template.findUnique({
    where: { id: templateId },
    select: { id: true, workspaceId: true },
  });
  if (!template) return null;

  const member = await verifyWorkspaceMembership(prisma, template.workspaceId, userId);
  if (!member) return null;

  return { template, member };
}

/** The same for changing its parts: guests change nothing. */
async function verifyTemplateChange(prisma: PrismaClient, templateId: string, userId: string) {
  const access = await verifyTemplateAccess(prisma, templateId, userId);
  return access === null || access.member.role === "GUEST" ? null : access;
}

export async function getTemplate(
  prisma: PrismaClient,
  templateId: string,
  userId: string,
) {
  const access = await verifyTemplateAccess(prisma, templateId, userId);
  if (!access) return null;

  return prisma.template.findUnique({
    where: { id: templateId },
    include: {
      components: {
        orderBy: { sortOrder: "asc" },
        include: {
          child: { select: { name: true } },
        },
      },
    },
  });
}

export async function listTemplates(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
) {
  const member = await verifyWorkspaceMembership(prisma, workspaceId, userId);
  if (!member) return { error: "FORBIDDEN" as const, message: "Not a workspace member" };

  const templates = await prisma.template.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "desc" },
    include: { _count: { select: { components: true } } },
  });

  return { data: templates };
}

export async function listGalleryTemplates(prisma: PrismaClient) {
  const templates = await prisma.template.findMany({
    where: { isGlobal: true, isPublished: true },
    orderBy: [{ category: "asc" }, { name: "asc" }],
    include: {
      _count: { select: { components: true, templateTasks: true } },
    },
  });
  return { data: templates };
}

export async function importGalleryTemplate(
  prisma: PrismaClient,
  templateId: string,
  userId: string,
  workspaceId: string,
) {
  const member = await verifyWorkspaceMembership(prisma, workspaceId, userId);
  if (!member) return { error: "FORBIDDEN" as const, message: "Not a workspace member" };

  const source = await prisma.template.findUnique({
    where: { id: templateId },
    include: { templateTasks: true },
  });
  if (!source || !source.isGlobal) {
    return { error: "NOT_FOUND" as const, message: "Template not found in gallery" };
  }

  const cloned = await prisma.$transaction(async (tx) => {
    const t = await tx.template.create({
      data: {
        workspaceId,
        name: source.name,
        description: source.description,
        category: source.category,
        thumbnailUrl: source.thumbnailUrl,
        version: 1,
        isPublished: true,
        isGlobal: false,
        structure: source.structure as object,
        variables: source.variables as object,
      },
    });
    if (source.templateTasks.length > 0) {
      await tx.templateTask.createMany({
        data: source.templateTasks.map((task) => ({
          templateId: t.id,
          title: task.title,
          description: task.description as object,
          status: task.status,
          priority: task.priority,
          relativeStartDays: task.relativeStartDays,
          relativeDueDays: task.relativeDueDays,
          sortOrder: task.sortOrder,
          parentKey: task.parentKey,
          sectionKey: task.sectionKey,
          checklistItems: task.checklistItems as object,
          recurrenceConfig: task.recurrenceConfig as object,
          metadata: task.metadata as object,
        })),
      });
    }
    return t;
  });

  return { data: cloned };
}

export async function addComponent(
  prisma: PrismaClient,
  parentTemplateId: string,
  userId: string,
  data: CreateComponentInput,
) {
  const access = await verifyTemplateChange(prisma, parentTemplateId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Parent template not found" };

  const childTemplate = await prisma.template.findUnique({
    where: { id: data.childTemplateId },
    select: { id: true, workspaceId: true },
  });
  if (!childTemplate) return { error: "NOT_FOUND" as const, message: "Child template not found" };
  // A child template must live in the same workspace as its parent — a
  // foreign id answers the same NOT_FOUND as a missing one (spec 078 §2
  // item 5: the childTemplateId arrives in the request body, which the URL
  // guard cannot see).
  if (childTemplate.workspaceId !== access.template.workspaceId) {
    return { error: "NOT_FOUND" as const, message: "Child template not found" };
  }

  const hasCycle = await detectCycle(parentTemplateId, data.childTemplateId, prisma);
  if (hasCycle) {
    return { error: "CYCLE_DETECTED" as const, message: "Adding this component would create a circular reference" };
  }

  const existingKey = await prisma.templateComponent.findUnique({
    where: { parentTemplateId_key: { parentTemplateId, key: data.key } },
  });
  if (existingKey) {
    return { error: "DUPLICATE_KEY" as const, message: `Component key "${data.key}" already exists in this template` };
  }

  const capGate = await assertCapability(
    prisma,
    { workspaceId: access.template.workspaceId },
    "templateComposition",
    { actorUserId: userId },
  );
  if (!capGate.ok) return capGate.error;

  const component = await prisma.templateComponent.create({
    data: {
      parentTemplateId,
      childTemplateId: data.childTemplateId,
      key: data.key,
      label: data.label,
      inclusionMode: data.inclusionMode,
      outputMode: data.outputMode,
      sortOrder: data.sortOrder,
      variableBindings: data.variableBindings as unknown as Prisma.InputJsonValue,
      dynamicOptions: data.dynamicOptions as unknown as Prisma.InputJsonValue ?? undefined,
      minSelections: data.minSelections,
      maxSelections: data.maxSelections,
    },
  });

  return { data: component };
}

export async function updateComponent(
  prisma: PrismaClient,
  componentId: string,
  userId: string,
  data: UpdateComponentInput,
  expectedParentTemplateId?: string,
) {
  const component = await prisma.templateComponent.findUnique({
    where: { id: componentId },
    select: { id: true, parentTemplateId: true },
  });
  if (!component || (expectedParentTemplateId && component.parentTemplateId !== expectedParentTemplateId)) {
    return { error: "NOT_FOUND" as const, message: "Component not found" };
  }

  const access = await verifyTemplateChange(prisma, component.parentTemplateId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Component not found" };

  const updated = await prisma.templateComponent.update({
    where: { id: componentId },
    data: {
      label: data.label,
      inclusionMode: data.inclusionMode,
      outputMode: data.outputMode,
      sortOrder: data.sortOrder,
      variableBindings: data.variableBindings as unknown as Prisma.InputJsonValue,
      dynamicOptions: data.dynamicOptions as unknown as Prisma.InputJsonValue,
      minSelections: data.minSelections,
      maxSelections: data.maxSelections,
    },
  });

  return { data: updated };
}

export async function deleteComponent(
  prisma: PrismaClient,
  componentId: string,
  userId: string,
  expectedParentTemplateId?: string,
) {
  const component = await prisma.templateComponent.findUnique({
    where: { id: componentId },
    select: { id: true, parentTemplateId: true },
  });
  if (!component || (expectedParentTemplateId && component.parentTemplateId !== expectedParentTemplateId)) {
    return { error: "NOT_FOUND" as const, message: "Component not found" };
  }

  const access = await verifyTemplateAccess(prisma, component.parentTemplateId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Component not found" };
  if (!(await isAdministrator(prisma, { workspaceId: access.template.workspaceId, userId }))) {
    return { error: "FORBIDDEN" as const, message: "Only an owner or an admin can delete a component" };
  }

  await prisma.templateComponent.delete({
    where: { id: componentId },
  });

  return { data: { deleted: true } };
}

export async function reorderComponents(
  prisma: PrismaClient,
  parentTemplateId: string,
  userId: string,
  data: ReorderComponentsInput,
) {
  const access = await verifyTemplateChange(prisma, parentTemplateId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Template not found" };

  // Every component id must belong to the URL template — the access check
  // above only proves the CALLER may touch THIS template, not that each id in
  // the body does. A foreign id is the same 404 as a missing component, and
  // nothing is updated (all-or-nothing).
  const ids = data.components.map((c) => c.id);
  const ownedCount = await prisma.templateComponent.count({
    where: { parentTemplateId, id: { in: ids } },
  });
  if (ownedCount !== ids.length) {
    return { error: "NOT_FOUND" as const, message: "Component not found" };
  }

  const updated = await prisma.$transaction(
    data.components.map((c) =>
      prisma.templateComponent.update({
        where: { id: c.id },
        data: { sortOrder: c.sortOrder },
      }),
    ),
  );

  return { data: updated };
}

export async function getComponents(
  prisma: PrismaClient,
  templateId: string,
) {
  return prisma.templateComponent.findMany({
    where: { parentTemplateId: templateId },
    orderBy: { sortOrder: "asc" },
    include: {
      child: {
        select: { name: true, description: true, structure: true },
      },
    },
  });
}
