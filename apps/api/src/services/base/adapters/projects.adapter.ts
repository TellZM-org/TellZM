import { ProjectStatus, type Prisma, type PrismaClient } from "@prisma/client";
import type { BaseField, FilterLeaf, ProjectedRecord } from "@axon/shared-types";
import { getProjectAccess, projectWhere } from "../../project-access/index.js";
import { choiceCondition, dateCondition, pageArgs, pageOf, textCondition } from "./conditions.js";
import type { SystemTableAdapter, SystemListOpts, SystemGetOpts } from "./types.js";

const PROJECT_FIELDS: BaseField[] = [
  mk("name", "Name", "text", true),
  mk("status", "Status", "text"),
  mk("ownerId", "Owner", "text"),
  mk("startDate", "Start date", "date"),
  mk("endDate", "End date", "date"),
  mk("archivedAt", "Archived at", "datetime"),
  mk("createdAt", "Created", "datetime"),
  mk("updatedAt", "Updated", "datetime"),
];

function mk(id: string, name: string, type: BaseField["type"], isPrimary = false): BaseField {
  return {
    id,
    tableId: "system:projects",
    name,
    type,
    config: { type } as BaseField["config"],
    position: 0,
    isPrimary,
    deletedAt: null,
  };
}

const COLUMNS = {
  id: true,
  name: true,
  status: true,
  startDate: true,
  endDate: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.ProjectSelect;

function toProjected(project: Prisma.ProjectGetPayload<{ select: typeof COLUMNS }>): ProjectedRecord {
  const { id, name, status, startDate, endDate, archivedAt, createdAt, updatedAt } = project;
  return {
    id,
    sourceRef: { kind: "system", id: "projects" },
    values: {
      name,
      status,
      // A project has no owner column; the field stays for the views that show it.
      ownerId: null,
      startDate: startDate?.toISOString() ?? null,
      endDate: endDate?.toISOString() ?? null,
      archivedAt: archivedAt?.toISOString() ?? null,
      createdAt: createdAt.toISOString(),
      updatedAt: updatedAt.toISOString(),
    },
    isReadOnly: true,
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
  };
}

const NONE: Prisma.ProjectWhereInput = { id: { in: [] } };

function condition(leaf: FilterLeaf): Prisma.ProjectWhereInput {
  const empty = leaf.op === "is_empty";
  switch (leaf.fieldId) {
    case "name":
      return empty ? NONE : { name: textCondition(leaf) };
    case "status":
      return empty ? NONE : { status: choiceCondition(leaf, ProjectStatus) };
    case "ownerId":
      return empty ? {} : NONE;
    case "startDate":
      return { startDate: empty ? null : dateCondition(leaf) };
    case "endDate":
      return { endDate: empty ? null : dateCondition(leaf) };
    case "archivedAt":
      return { archivedAt: empty ? null : dateCondition(leaf) };
    case "createdAt":
      return empty ? NONE : { createdAt: dateCondition(leaf) };
    case "updatedAt":
      return empty ? NONE : { updatedAt: dateCondition(leaf) };
    default:
      return NONE;
  }
}

export const projectsAdapter: SystemTableAdapter = {
  key: "projects",
  getFields: () => PROJECT_FIELDS,

  async list(prisma: PrismaClient, opts: SystemListOpts) {
    const access = await getProjectAccess(prisma, opts.userId, opts.workspaceId);
    // As in the list of projects: no archived ones and none that a process made.
    const listed = { archivedAt: null, processTemplateId: null, sourceFormProcessInstanceId: null };
    const conditions = (opts.filter?.children ?? []).map(condition);
    const rows = await prisma.project.findMany({
      where: projectWhere(access, listed, ...conditions),
      select: COLUMNS,
      orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
      ...pageArgs(opts),
    });
    return pageOf(rows.map(toProjected), opts);
  },

  async get(prisma: PrismaClient, opts: SystemGetOpts) {
    const access = await getProjectAccess(prisma, opts.userId, opts.workspaceId);
    const project = await prisma.project.findFirst({ where: projectWhere(access, { id: opts.recordId }), select: COLUMNS });
    return project && toProjected(project);
  },
};
