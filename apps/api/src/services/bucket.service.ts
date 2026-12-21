import type { PrismaClient } from "@prisma/client";
import type {
  CreateBucketInput,
  UpdateBucketInput,
  CreateBucketRuleInput,
  UpdateBucketRuleInput,
  BucketEntityType,
  BucketDTO,
  BucketAssignmentDTO,
  BucketMappingRuleDTO,
  EffectiveBucketDTO,
  BucketGroupDTO,
  BucketGroupItem,
  BucketGroupedResponse,
} from "@axon/shared-types";
import { verifyTaskAccess } from "./task-access.js";

const MAX_BUCKETS_PER_USER = 20;

// ─── Bucket CRUD ──────────────────────────────────────────────

export async function listBuckets(
  prisma: PrismaClient,
  userId: string,
): Promise<{ data: BucketDTO[] }> {
  const buckets = await prisma.bucket.findMany({
    where: { userId },
    include: { _count: { select: { assignments: true } } },
    orderBy: { sortOrder: "asc" },
  });

  return {
    data: buckets.map((b) => ({
      id: b.id,
      name: b.name,
      color: b.color,
      sortOrder: b.sortOrder,
      assignmentCount: b._count.assignments,
    })),
  };
}

export async function createBucket(
  prisma: PrismaClient,
  userId: string,
  data: CreateBucketInput,
) {
  const count = await prisma.bucket.count({ where: { userId } });
  if (count >= MAX_BUCKETS_PER_USER) {
    return { error: "LIMIT_REACHED" as const, message: `Maximum of ${MAX_BUCKETS_PER_USER} buckets per user` };
  }

  const existing = await prisma.bucket.findUnique({
    where: { userId_name: { userId, name: data.name } },
  });
  if (existing) {
    return { error: "CONFLICT" as const, message: "A bucket with this name already exists" };
  }

  // Place new bucket at the end
  const lastBucket = await prisma.bucket.findFirst({
    where: { userId },
    orderBy: { sortOrder: "desc" },
    select: { sortOrder: true },
  });
  const nextSortOrder = (lastBucket?.sortOrder ?? 0) + 1;

  const bucket = await prisma.bucket.create({
    data: {
      userId,
      name: data.name,
      color: data.color ?? null,
      sortOrder: nextSortOrder,
    },
  });

  return {
    data: {
      id: bucket.id,
      name: bucket.name,
      color: bucket.color,
      sortOrder: bucket.sortOrder,
      assignmentCount: 0,
    } satisfies BucketDTO,
  };
}

export async function updateBucket(
  prisma: PrismaClient,
  userId: string,
  bucketId: string,
  data: UpdateBucketInput,
) {
  const bucket = await prisma.bucket.findUnique({ where: { id: bucketId } });
  if (!bucket || bucket.userId !== userId) {
    return { error: "NOT_FOUND" as const, message: "Bucket not found" };
  }

  if (data.name && data.name !== bucket.name) {
    const existing = await prisma.bucket.findUnique({
      where: { userId_name: { userId, name: data.name } },
    });
    if (existing) {
      return { error: "CONFLICT" as const, message: "A bucket with this name already exists" };
    }
  }

  const updated = await prisma.bucket.update({
    where: { id: bucketId },
    data: {
      ...(data.name !== undefined && { name: data.name }),
      ...(data.color !== undefined && { color: data.color }),
      ...(data.sortOrder !== undefined && { sortOrder: data.sortOrder }),
    },
    include: { _count: { select: { assignments: true } } },
  });

  return {
    data: {
      id: updated.id,
      name: updated.name,
      color: updated.color,
      sortOrder: updated.sortOrder,
      assignmentCount: updated._count.assignments,
    } satisfies BucketDTO,
  };
}

export async function deleteBucket(
  prisma: PrismaClient,
  userId: string,
  bucketId: string,
) {
  const bucket = await prisma.bucket.findUnique({ where: { id: bucketId } });
  if (!bucket || bucket.userId !== userId) {
    return { error: "NOT_FOUND" as const, message: "Bucket not found" };
  }

  // Cascade deletes assignments via Prisma relation onDelete: Cascade
  await prisma.bucket.delete({ where: { id: bucketId } });

  return { data: { deleted: true } };
}

export async function reorderBuckets(
  prisma: PrismaClient,
  userId: string,
  order: Array<{ id: string; sortOrder: number }>,
) {
  await prisma.$transaction(
    order.map((item) =>
      prisma.bucket.updateMany({
        where: { id: item.id, userId },
        data: { sortOrder: item.sortOrder },
      }),
    ),
  );

  return { data: { reordered: true } };
}

// ─── Assignments ──────────────────────────────────────────────

export async function assignToBucket(
  prisma: PrismaClient,
  userId: string,
  bucketId: string,
  items: Array<{ entityType: BucketEntityType; entityId: string }>,
) {
  // Verify bucket ownership
  const bucket = await prisma.bucket.findUnique({ where: { id: bucketId } });
  if (!bucket || bucket.userId !== userId) {
    return { error: "NOT_FOUND" as const, message: "Bucket not found" };
  }

  // Upsert each assignment (userId+entityType+entityId is unique)
  await prisma.$transaction(
    items.map((item) =>
      prisma.bucketAssignment.upsert({
        where: {
          userId_entityType_entityId: {
            userId,
            entityType: item.entityType,
            entityId: item.entityId,
          },
        },
        create: {
          userId,
          bucketId,
          entityType: item.entityType,
          entityId: item.entityId,
          isExplicit: true,
        },
        update: {
          bucketId,
          isExplicit: true,
        },
      }),
    ),
  );

  return { data: { assigned: items.length } };
}

export async function removeAssignment(
  prisma: PrismaClient,
  userId: string,
  items: Array<{ entityType: BucketEntityType; entityId: string }>,
) {
  await prisma.$transaction(
    items.map((item) =>
      prisma.bucketAssignment.deleteMany({
        where: {
          userId,
          entityType: item.entityType,
          entityId: item.entityId,
        },
      }),
    ),
  );

  return { data: { removed: items.length } };
}

export async function listAssignments(
  prisma: PrismaClient,
  userId: string,
  filters: { entityType?: string; bucketId?: string; workspaceId?: string },
): Promise<{ data: BucketAssignmentDTO[] }> {
  const where: Record<string, unknown> = { userId };
  if (filters.entityType) where.entityType = filters.entityType;
  if (filters.bucketId) where.bucketId = filters.bucketId;

  const assignments = await prisma.bucketAssignment.findMany({
    where,
    include: {
      bucket: { select: { name: true, color: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  return {
    data: assignments.map((a) => ({
      id: a.id,
      bucketId: a.bucketId,
      bucketName: a.bucket.name,
      bucketColor: a.bucket.color,
      entityType: a.entityType as BucketEntityType,
      entityId: a.entityId,
      isExplicit: a.isExplicit,
    })),
  };
}

export async function getEffectiveBucket(
  prisma: PrismaClient,
  userId: string,
  entityType: string,
  entityId: string,
): Promise<{ data: EffectiveBucketDTO }> {
  // 1) Check explicit assignment
  const explicit = await prisma.bucketAssignment.findUnique({
    where: {
      userId_entityType_entityId: { userId, entityType, entityId },
    },
    include: { bucket: { select: { id: true, name: true, color: true } } },
  });

  if (explicit) {
    return {
      data: {
        bucketId: explicit.bucket.id,
        bucketName: explicit.bucket.name,
        bucketColor: explicit.bucket.color,
        source: "explicit",
      },
    };
  }

  // 2) If TASK: check parent project assignment
  if (entityType === "TASK") {
    const task = await prisma.task.findUnique({
      where: { id: entityId },
      select: { projectId: true },
    });

    if (task?.projectId) {
      const projectAssignment = await prisma.bucketAssignment.findUnique({
        where: {
          userId_entityType_entityId: {
            userId,
            entityType: "PROJECT",
            entityId: task.projectId,
          },
        },
        include: { bucket: { select: { id: true, name: true, color: true } } },
      });

      if (projectAssignment) {
        return {
          data: {
            bucketId: projectAssignment.bucket.id,
            bucketName: projectAssignment.bucket.name,
            bucketColor: projectAssignment.bucket.color,
            source: "inherited",
          },
        };
      }
    }
  }

  // 3) Check mapping rules
  const rules = await prisma.bucketMappingRule.findMany({
    where: { userId },
    include: { bucket: { select: { id: true, name: true, color: true } } },
    orderBy: { sortOrder: "asc" },
  });

  if (rules.length > 0) {
    // Check TAG-based rules
    const tagRules = rules.filter((r) => r.conditionType === "TAG");
    if (tagRules.length > 0) {
      // Determine which tags are on this entity. Reading a task's tags is a
      // read of that task: unless the caller can access it (same active
      // membership floor as everywhere else — spec 078 R5), the answer is
      // exactly what a task with no tags would produce.
      let tagNames: string[] = [];
      if (entityType === "TASK") {
        const canAccess = (await verifyTaskAccess(prisma, entityId, userId)) !== null;
        if (canAccess) {
          const taskTags = await prisma.taskTag.findMany({
            where: { taskId: entityId },
            include: { tag: { select: { name: true } } },
          });
          tagNames = taskTags.map((tt) => tt.tag.name);
        }
      }

      for (const rule of tagRules) {
        if (tagNames.includes(rule.conditionValue)) {
          return {
            data: {
              bucketId: rule.bucket.id,
              bucketName: rule.bucket.name,
              bucketColor: rule.bucket.color,
              source: "rule",
            },
          };
        }
      }
    }
  }

  // 4) None found
  return {
    data: {
      bucketId: null,
      bucketName: null,
      bucketColor: null,
      source: "none",
    },
  };
}

// ─── Grouped View ─────────────────────────────────────────────

export async function getGroupedView(
  prisma: PrismaClient,
  userId: string,
  filters: { workspaceId?: string; entityType?: string },
): Promise<{ data: BucketGroupedResponse }> {
  // Get user's workspace memberships
  const memberships = await prisma.workspaceMember.findMany({
    where: {
      userId,
      isActive: true,
      workspace: { deletedAt: null },
      ...(filters.workspaceId ? { workspaceId: filters.workspaceId } : {}),
    },
    include: {
      workspace: { select: { id: true, name: true, slug: true } },
    },
  });

  const workspaceIds = memberships.map((m) => m.workspaceId);
  const workspaceMap = new Map(
    memberships.map((m) => [m.workspaceId, { name: m.workspace.name, slug: m.workspace.slug }]),
  );

  if (workspaceIds.length === 0) {
    return { data: { groups: [] } };
  }

  const items: BucketGroupItem[] = [];

  const shouldInclude = (type: string) => !filters.entityType || filters.entityType === type;

  // Fetch tasks assigned to user
  if (shouldInclude("TASK")) {
    const tasks = await prisma.task.findMany({
      where: {
        assigneeId: userId,
        project: { workspaceId: { in: workspaceIds } },
        deletedAt: null,
      },
      include: {
        project: { select: { workspaceId: true, slug: true } },
      },
    });

    for (const t of tasks) {
      const ws = workspaceMap.get(t.project.workspaceId);
      if (!ws) continue;
      items.push({
        entityType: "TASK",
        entityId: t.id,
        title: t.title,
        workspaceId: t.project.workspaceId,
        workspaceName: ws.name,
        workspaceSlug: ws.slug,
        status: t.status ?? undefined,
        priority: t.priority ?? undefined,
        dueDate: t.dueDate?.toISOString() ?? null,
        slug: t.project.slug ?? undefined,
      });
    }
  }

  // Fetch projects where user is a member
  if (shouldInclude("PROJECT")) {
    const projectMembers = await prisma.projectMember.findMany({
      where: {
        userId,
        project: { workspaceId: { in: workspaceIds }, deletedAt: null },
      },
      include: {
        project: {
          select: { id: true, name: true, workspaceId: true, status: true, slug: true },
        },
      },
    });

    for (const pm of projectMembers) {
      const ws = workspaceMap.get(pm.project.workspaceId);
      if (!ws) continue;
      items.push({
        entityType: "PROJECT",
        entityId: pm.project.id,
        title: pm.project.name,
        workspaceId: pm.project.workspaceId,
        workspaceName: ws.name,
        workspaceSlug: ws.slug,
        status: pm.project.status ?? undefined,
        slug: pm.project.slug ?? undefined,
      });
    }
  }

  // Fetch GTD records from personal workspace
  if (shouldInclude("GTD_RECORD")) {
    const personalWs = memberships.find((m) => (m.workspace as { isPersonal?: boolean }).isPersonal);
    if (personalWs) {
      const gtdTable = await prisma.baseTable.findFirst({
        where: { workspaceId: personalWs.workspaceId, isSystemGtd: true, deletedAt: null },
        include: { fields: { where: { deletedAt: null }, orderBy: { position: "asc" } } },
      });
      if (gtdTable) {
        const fieldByName = new Map(gtdTable.fields.map((f) => [f.name, f.id]));
        const titleFieldId = fieldByName.get("Title");
        const statusFieldId = fieldByName.get("Status");
        const priorityFieldId = fieldByName.get("Priority");
        const dueDateFieldId = fieldByName.get("Due Date");

        const gtdRecords = await prisma.baseRecord.findMany({
          where: { tableId: gtdTable.id, deletedAt: null },
        });

        const ws = workspaceMap.get(personalWs.workspaceId);
        if (ws) {
          for (const record of gtdRecords) {
            const values = record.values as Record<string, unknown>;
            const statusVal = statusFieldId ? (values[statusFieldId] as string | null) : null;
            if (statusVal === "done") continue;

            items.push({
              entityType: "GTD_RECORD",
              entityId: record.id,
              title: titleFieldId ? String(values[titleFieldId] ?? record.id.slice(0, 8)) : record.id.slice(0, 8),
              workspaceId: personalWs.workspaceId,
              workspaceName: ws.name,
              workspaceSlug: ws.slug,
              status: statusVal ?? undefined,
              priority: priorityFieldId ? (values[priorityFieldId] as string | undefined) : undefined,
              dueDate: dueDateFieldId ? (values[dueDateFieldId] as string | null) : null,
            });
          }
        }
      }
    }
  }

  // Fetch routines where user is participant
  if (shouldInclude("ROUTINE")) {
    const routines = await prisma.routine.findMany({
      where: {
        participants: { some: { userId } },
        workspaceId: { in: workspaceIds },
      },
      select: { id: true, name: true, workspaceId: true },
    });

    for (const r of routines) {
      const ws = workspaceMap.get(r.workspaceId);
      if (!ws) continue;
      items.push({
        entityType: "ROUTINE",
        entityId: r.id,
        title: r.name,
        workspaceId: r.workspaceId,
        workspaceName: ws.name,
        workspaceSlug: ws.slug,
      });
    }
  }

  // Resolve effective bucket for each item (supports inheritance + rules)
  const buckets = await prisma.bucket.findMany({
    where: { userId },
    orderBy: { sortOrder: "asc" },
  });

  // Group items by bucket using getEffectiveBucket
  const groupMap = new Map<string | null, Array<BucketGroupItem & { source?: string }>>();
  for (const b of buckets) {
    groupMap.set(b.id, []);
  }
  groupMap.set(null, []);

  for (const item of items) {
    const effective = await getEffectiveBucket(prisma, userId, item.entityType, item.entityId);
    const groupId = effective.data.bucketId;

    if (!groupMap.has(groupId)) {
      groupMap.set(groupId, []);
    }
    groupMap.get(groupId)!.push({ ...item, source: effective.data.source });
  }

  // Build response groups
  const groups: BucketGroupDTO[] = [];

  for (const b of buckets) {
    const groupItems = groupMap.get(b.id) ?? [];
    groups.push({
      bucket: { id: b.id, name: b.name, color: b.color },
      items: groupItems,
    });
  }

  // Add unassigned group
  const unassignedItems = groupMap.get(null) ?? [];
  groups.push({
    bucket: null,
    items: unassignedItems,
  });

  return { data: { groups } };
}

// ─── Mapping Rules CRUD ──────────────────────────────────────

export async function listRules(
  prisma: PrismaClient,
  userId: string,
): Promise<{ data: BucketMappingRuleDTO[] }> {
  const rules = await prisma.bucketMappingRule.findMany({
    where: { userId },
    include: { bucket: { select: { name: true } } },
    orderBy: { sortOrder: "asc" },
  });

  return {
    data: rules.map((r) => ({
      id: r.id,
      bucketId: r.bucketId,
      bucketName: r.bucket.name,
      conditionType: r.conditionType,
      conditionValue: r.conditionValue,
      sortOrder: r.sortOrder,
    })),
  };
}

export async function createRule(
  prisma: PrismaClient,
  userId: string,
  data: CreateBucketRuleInput,
) {
  // Verify bucket ownership
  const bucket = await prisma.bucket.findUnique({ where: { id: data.bucketId } });
  if (!bucket || bucket.userId !== userId) {
    return { error: "NOT_FOUND" as const, message: "Bucket not found" };
  }

  // Place at the end
  const last = await prisma.bucketMappingRule.findFirst({
    where: { userId },
    orderBy: { sortOrder: "desc" },
    select: { sortOrder: true },
  });
  const nextSortOrder = (last?.sortOrder ?? 0) + 1;

  const rule = await prisma.bucketMappingRule.create({
    data: {
      userId,
      bucketId: data.bucketId,
      conditionType: data.conditionType,
      conditionValue: data.conditionValue,
      sortOrder: nextSortOrder,
    },
    include: { bucket: { select: { name: true } } },
  });

  return {
    data: {
      id: rule.id,
      bucketId: rule.bucketId,
      bucketName: rule.bucket.name,
      conditionType: rule.conditionType,
      conditionValue: rule.conditionValue,
      sortOrder: rule.sortOrder,
    } satisfies BucketMappingRuleDTO,
  };
}

export async function updateRule(
  prisma: PrismaClient,
  userId: string,
  ruleId: string,
  data: UpdateBucketRuleInput,
) {
  const rule = await prisma.bucketMappingRule.findUnique({ where: { id: ruleId } });
  if (!rule || rule.userId !== userId) {
    return { error: "NOT_FOUND" as const, message: "Rule not found" };
  }

  if (data.bucketId) {
    const bucket = await prisma.bucket.findUnique({ where: { id: data.bucketId } });
    if (!bucket || bucket.userId !== userId) {
      return { error: "NOT_FOUND" as const, message: "Bucket not found" };
    }
  }

  const updated = await prisma.bucketMappingRule.update({
    where: { id: ruleId },
    data: {
      ...(data.bucketId !== undefined && { bucketId: data.bucketId }),
      ...(data.conditionValue !== undefined && { conditionValue: data.conditionValue }),
      ...(data.sortOrder !== undefined && { sortOrder: data.sortOrder }),
    },
    include: { bucket: { select: { name: true } } },
  });

  return {
    data: {
      id: updated.id,
      bucketId: updated.bucketId,
      bucketName: updated.bucket.name,
      conditionType: updated.conditionType,
      conditionValue: updated.conditionValue,
      sortOrder: updated.sortOrder,
    } satisfies BucketMappingRuleDTO,
  };
}

export async function deleteRule(
  prisma: PrismaClient,
  userId: string,
  ruleId: string,
) {
  const rule = await prisma.bucketMappingRule.findUnique({ where: { id: ruleId } });
  if (!rule || rule.userId !== userId) {
    return { error: "NOT_FOUND" as const, message: "Rule not found" };
  }

  await prisma.bucketMappingRule.delete({ where: { id: ruleId } });

  return { data: { deleted: true } };
}

// ─── Evaluate rules for a newly created item ────────────────

export async function evaluateRulesForItem(
  prisma: PrismaClient,
  userId: string,
  entityType: BucketEntityType,
  entityId: string,
  tagNames: string[],
) {
  // Only run if there's no explicit assignment already
  const existing = await prisma.bucketAssignment.findUnique({
    where: {
      userId_entityType_entityId: { userId, entityType, entityId },
    },
  });
  if (existing) return;

  const rules = await prisma.bucketMappingRule.findMany({
    where: { userId, conditionType: "TAG" },
    orderBy: { sortOrder: "asc" },
  });

  for (const rule of rules) {
    if (tagNames.includes(rule.conditionValue)) {
      await prisma.bucketAssignment.create({
        data: {
          userId,
          bucketId: rule.bucketId,
          entityType,
          entityId,
          isExplicit: false,
        },
      });
      return;
    }
  }
}
