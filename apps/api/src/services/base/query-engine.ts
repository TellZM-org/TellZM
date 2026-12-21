import type { PrismaClient } from "@prisma/client";
import type {
  BaseField,
  FilterTree,
  ProjectedRecord,
  SortSpec,
  SourceRef,
  SystemTableKey,
} from "@axon/shared-types";
import { tasksAdapter } from "./adapters/tasks.adapter.js";
import { projectsAdapter } from "./adapters/projects.adapter.js";
import { routineRunsAdapter } from "./adapters/routine-runs.adapter.js";
import type { SystemTableAdapter } from "./adapters/types.js";
import * as recordService from "./base-record.service.js";
import type { ServiceResult } from "../../lib/service-result.js";

const ADAPTERS: Record<SystemTableKey, SystemTableAdapter> = {
  tasks: tasksAdapter,
  projects: projectsAdapter,
  routine_runs: routineRunsAdapter,
};

export function getSystemAdapter(key: string): SystemTableAdapter | null {
  if (key === "tasks" || key === "projects" || key === "routine_runs") {
    return ADAPTERS[key];
  }
  return null;
}

export function getSystemFields(key: SystemTableKey): BaseField[] {
  return ADAPTERS[key].getFields();
}

export async function queryRecords(
  prisma: PrismaClient,
  source: SourceRef,
  opts: {
    userId: string;
    workspaceId: string;
    filter?: FilterTree;
    sort?: SortSpec;
    cursor?: string;
    limit?: number;
  },
): Promise<ServiceResult<{ items: ProjectedRecord[]; nextCursor: string | null }>> {
  const limit = Math.min(Math.max(1, opts.limit ?? 100), 500);

  if (source.kind === "custom") {
    return recordService.listRecords(prisma, source, {
      filter: opts.filter,
      sort: opts.sort,
      cursor: opts.cursor,
      limit,
    });
  }

  const adapter = getSystemAdapter(source.id);
  if (!adapter) return { error: "UNKNOWN_SOURCE", message: `Unknown system source: ${source.id}` };

  const result = await adapter.list(prisma, {
    userId: opts.userId,
    workspaceId: opts.workspaceId,
    filter: opts.filter,
    sort: opts.sort,
    cursor: opts.cursor,
    limit,
  });
  return { data: result };
}

export async function queryRecord(
  prisma: PrismaClient,
  source: SourceRef,
  recordId: string,
  opts: { userId: string; workspaceId: string },
): Promise<ServiceResult<ProjectedRecord>> {
  if (source.kind === "custom") {
    return recordService.getRecord(prisma, recordId);
  }
  const adapter = getSystemAdapter(source.id);
  if (!adapter) return { error: "UNKNOWN_SOURCE", message: `Unknown system source: ${source.id}` };
  const record = await adapter.get(prisma, {
    userId: opts.userId,
    workspaceId: opts.workspaceId,
    recordId,
  });
  if (!record) return { error: "NOT_FOUND", message: "Record not found" };
  return { data: record };
}
