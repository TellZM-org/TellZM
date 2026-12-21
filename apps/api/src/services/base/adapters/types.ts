import type { PrismaClient } from "@prisma/client";
import type {
  BaseField,
  FilterTree,
  ProjectedRecord,
  SortSpec,
  SystemTableKey,
} from "@axon/shared-types";

export type SystemListOpts = {
  userId: string;
  workspaceId: string;
  filter?: FilterTree;
  sort?: SortSpec;
  cursor?: string;
  limit: number;
};

export type SystemGetOpts = {
  userId: string;
  workspaceId: string;
  recordId: string;
};

export interface SystemTableAdapter {
  readonly key: SystemTableKey;
  getFields(): BaseField[];
  list(
    prisma: PrismaClient,
    opts: SystemListOpts,
  ): Promise<{ items: ProjectedRecord[]; nextCursor: string | null }>;
  get(prisma: PrismaClient, opts: SystemGetOpts): Promise<ProjectedRecord | null>;
}
