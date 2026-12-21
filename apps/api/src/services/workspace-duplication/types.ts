/**
 * Shared types for the workspace duplication pipeline.
 *
 * The BullMQ job carries a DuplicateRequest. runDuplication produces a
 * JobState. Cloners follow the ClonerModule interface and share an
 * IdRegistry that maps every source-row id to its newly-allocated
 * destination-row id.
 */

export type DuplicateRequest = {
  sourceWorkspaceId: string;
  targetCompanyId: string;
  actorId: string;
  newName: string;
  newSlug?: string;
  entities: {
    roles: "skip" | "include";
    members: "skip" | "overlap_only";
    teams: "skip" | "structure" | "with_members";
    projects: "skip" | "structure_only" | "with_content";
    tables: "skip" | "structure_only" | "with_content";
    processes: "skip" | "structure_only" | "with_content";
    pages: "skip" | "structure_only" | "with_content";
    forms: "skip" | "structure_only" | "with_submissions";
    workflows: "skip" | "include";
    custom_fields: "skip" | "include";
    tags: "skip" | "include";
    calendars: "skip" | "structure_only" | "with_events";
    apps: "skip" | "structure_only" | "with_instances";
    whiteboards: "skip" | "with_content";
  };
};

export type IdRegistry = Map<string, string>;

export type JobStatus =
  | "queued"
  | "planning"
  | "creating"
  | "rewriting"
  | "completed"
  | "failed"
  | "partial_rewrites";

export type DuplicationReport = {
  skippedMembers: Array<{ userId: string; reason: string }>;
  droppedLinks: Array<{ linkType: string; sourceId: string; reason: string }>;
};

export type JobState = {
  jobId: string;
  status: JobStatus;
  progress: { entitiesTotal: number; entitiesDone: number };
  result?: { newWorkspaceId: string; report: DuplicationReport };
  error?: { code: string; message: string };
};

/**
 * Each cloner module owns one entity type. `create` runs in Stage 2 inside
 * the main transaction. `rewrite` (optional) runs in Stage 3 in its own
 * transaction and may report dropped cross-references for the job report.
 */
export type ClonerModule = {
  name: string;
  create(
    tx: unknown,
    req: DuplicateRequest,
    registry: IdRegistry,
    newWorkspaceId: string,
    report: DuplicationReport,
  ): Promise<void>;
  rewrite?(
    tx: unknown,
    req: DuplicateRequest,
    registry: IdRegistry,
    newWorkspaceId: string,
    report: DuplicationReport,
  ): Promise<void>;
};
