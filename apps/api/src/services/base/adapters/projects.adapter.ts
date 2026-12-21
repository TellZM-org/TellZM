import type { PrismaClient } from "@prisma/client";
import type { BaseField, FieldValue, ProjectedRecord } from "@axon/shared-types";
import * as projectService from "../../project.service.js";
import { evaluateLeafInMemory } from "../in-memory-filter.js";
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

function toProjected(project: Record<string, unknown>): ProjectedRecord {
  const values: Record<string, FieldValue> = {
    name: (project["name"] as string) ?? null,
    status: (project["status"] as string) ?? null,
    ownerId: (project["ownerId"] as string) ?? null,
    startDate: project["startDate"]
      ? new Date(project["startDate"] as string).toISOString()
      : null,
    endDate: project["endDate"]
      ? new Date(project["endDate"] as string).toISOString()
      : null,
    archivedAt: project["archivedAt"]
      ? new Date(project["archivedAt"] as string).toISOString()
      : null,
    createdAt: project["createdAt"]
      ? new Date(project["createdAt"] as string).toISOString()
      : null,
    updatedAt: project["updatedAt"]
      ? new Date(project["updatedAt"] as string).toISOString()
      : null,
  };
  return {
    id: project["id"] as string,
    sourceRef: { kind: "system", id: "projects" },
    values,
    isReadOnly: true,
    createdAt: project["createdAt"]
      ? new Date(project["createdAt"] as string).toISOString()
      : new Date().toISOString(),
    updatedAt: project["updatedAt"]
      ? new Date(project["updatedAt"] as string).toISOString()
      : new Date().toISOString(),
  };
}

export const projectsAdapter: SystemTableAdapter = {
  key: "projects",
  getFields: () => PROJECT_FIELDS,

  async list(prisma: PrismaClient, opts: SystemListOpts) {
    const result = await projectService.listProjects(prisma, opts.workspaceId, opts.userId);
    if ("error" in result) return { items: [], nextCursor: null };
    const projects = (result as { data: Array<Record<string, unknown>> }).data ?? [];
    let projected = projects.map(toProjected);

    if (opts.filter && opts.filter.children.length > 0) {
      projected = projected.filter((record) =>
        opts.filter!.children.every((leaf) => evaluateLeafInMemory(leaf, record)),
      );
    }

    let start = 0;
    if (opts.cursor) {
      const idx = projected.findIndex((r) => r.id === opts.cursor);
      start = idx >= 0 ? idx + 1 : 0;
    }
    const page = projected.slice(start, start + opts.limit);
    const nextCursor =
      start + opts.limit < projected.length ? page[page.length - 1]!.id : null;
    return { items: page, nextCursor };
  },

  async get(prisma: PrismaClient, opts: SystemGetOpts) {
    const project = await projectService.getProject(prisma, opts.recordId, opts.userId);
    if (!project || (project as { workspaceId?: string }).workspaceId !== opts.workspaceId)
      return null;
    return toProjected(project as unknown as Record<string, unknown>);
  },
};
