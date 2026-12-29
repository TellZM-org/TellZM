import { z } from "zod";

// ─── Enums ────────────────────────────────────────────────────

export const RoutineRoleEnum = z.enum(["OWNER", "MEMBER"]);
export type RoutineRole = z.output<typeof RoutineRoleEnum>;

/** Mirrors the Prisma `RoutineRunStatus` enum.
 *
 *  MISSED was absent here while present in the database — a run is stamped
 *  MISSED by the sweeper that runs when the following run is created, and prod
 *  holds thousands of runs including missed ones. Anything validating against
 *  this enum would have rejected real rows. */
export const RoutineRunStatusEnum = z.enum([
  "PENDING",
  "IN_PROGRESS",
  "COMPLETED",
  "SKIPPED",
  "MISSED",
]);
export type RoutineRunStatus = z.output<typeof RoutineRunStatusEnum>;

const RecurFrequencyValues = z.enum(["MINUTELY", "HOURLY", "DAILY", "WEEKLY", "BIWEEKLY", "MONTHLY", "QUARTERLY", "YEARLY"]);

// ─── Create / Update Schemas ──────────────────────────────────

export const CreateRoutineSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  frequency: RecurFrequencyValues,
  interval: z.number().int().min(1).default(1),
  daysOfWeek: z.array(z.number().int().min(0).max(6)).optional(),
  dayOfMonth: z.number().int().min(1).max(31).optional(),
  monthOfYear: z.number().int().min(1).max(12).optional(),
  priority: z.enum(["URGENT", "HIGH", "MEDIUM", "LOW", "NONE"]).default("NONE"),
  startDate: z.string().datetime(),
  endDate: z.string().datetime().optional(),
  timezone: z.string().default("UTC"),
  runHour: z.number().int().min(0).max(23).nullable().optional(),
  runMinute: z.number().int().min(0).max(59).nullable().optional(),
  color: z.string().max(20).optional(),
  tasks: z.array(z.object({
    title: z.string().min(1).max(500),
    description: z.string().max(2000).optional(),
    assigneeId: z.string().optional(),
  })).optional(),
});

export type CreateRoutineInput = z.output<typeof CreateRoutineSchema>;

export const UpdateRoutineSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).nullable().optional(),
  frequency: RecurFrequencyValues.optional(),
  interval: z.number().int().min(1).optional(),
  daysOfWeek: z.array(z.number().int().min(0).max(6)).optional(),
  dayOfMonth: z.number().int().min(1).max(31).nullable().optional(),
  monthOfYear: z.number().int().min(1).max(12).nullable().optional(),
  priority: z.enum(["URGENT", "HIGH", "MEDIUM", "LOW", "NONE"]).optional(),
  isActive: z.boolean().optional(),
  startDate: z.string().datetime().optional(),
  endDate: z.string().datetime().nullable().optional(),
  timezone: z.string().optional(),
  runHour: z.number().int().min(0).max(23).nullable().optional(),
  runMinute: z.number().int().min(0).max(59).nullable().optional(),
  color: z.string().max(20).nullable().optional(),
  /** Hands the routine to somebody else. */
  ownerId: z.string().min(1).optional(),
});

export type UpdateRoutineInput = z.output<typeof UpdateRoutineSchema>;

export const RoutineTaskTypeEnum = z.enum(["DATA_COLLECTION", "CALCULATION", "CONFIRMATION", "VALIDATION", "REVIEW", "APPROVAL"]);
export type RoutineTaskType = z.output<typeof RoutineTaskTypeEnum>;

export const AddDependencySchema = z.object({
  dependsOnId: z.string(),
});

export type AddDependencyInput = z.output<typeof AddDependencySchema>;

export const CompleteRoutineTaskSchema = z.object({
  completed: z.boolean(),
  completionData: z.record(z.string(), z.unknown()).optional(),
  completionStatus: z.string().optional(), // "approved", "rejected", "confirmed", "passed", "failed", "reviewed"
});

export type CompleteRoutineTaskInput = z.output<typeof CompleteRoutineTaskSchema>;

/** Rule that makes a routine step conditionally required based on the outcome
 *  of another step on the same routine. Mirrors `RoutineTask.requiredWhen`. */
export const RequiredWhenSchema = z.object({
  sourceTaskId: z.string(),
  when: z.discriminatedUnion("type", [
    // Triggered when the source step's completionStatus matches the literal
    // ("rejected", "failed", "approved", "passed", "confirmed", etc).
    z.object({ type: z.literal("status"), equals: z.string() }),
    // Triggered when the source CALCULATION step's numeric result satisfies
    // the comparison. `value2` is only used when op === "between".
    z.object({
      type: z.literal("calculation"),
      op: z.enum(["eq", "gt", "lt", "gte", "lte", "between"]),
      value: z.number(),
      value2: z.number().optional(),
    }),
  ]),
});

export type RequiredWhen = z.output<typeof RequiredWhenSchema>;

export const CreateRoutineTaskSchema = z.object({
  title: z.string().min(1).max(500),
  description: z.string().max(2000).optional(),
  assigneeId: z.string().optional(),
  sortOrder: z.number().optional(),
  taskType: RoutineTaskTypeEnum.optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  isActive: z.boolean().optional(),
  requiredWhen: RequiredWhenSchema.nullable().optional(),
});

export type CreateRoutineTaskInput = z.output<typeof CreateRoutineTaskSchema>;

export const UpdateRoutineTaskSchema = z.object({
  title: z.string().min(1).max(500).optional(),
  description: z.string().max(2000).nullable().optional(),
  assigneeId: z.string().nullable().optional(),
  sortOrder: z.number().optional(),
  taskType: RoutineTaskTypeEnum.optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  isActive: z.boolean().optional(),
  requiredWhen: RequiredWhenSchema.nullable().optional(),
});

export type UpdateRoutineTaskInput = z.output<typeof UpdateRoutineTaskSchema>;

export const InviteParticipantSchema = z.object({
  userId: z.string(),
  role: RoutineRoleEnum.default("MEMBER"),
});

export type InviteParticipantInput = z.output<typeof InviteParticipantSchema>;

// ─── DTOs ─────────────────────────────────────────────────────

export type RoutineTaskDTO = {
  id: string;
  title: string;
  description: string | null;
  sortOrder: number;
  assigneeId: string | null;
  parentId: string | null;
  taskType: RoutineTaskType;
  config: Record<string, unknown> | null;
  isActive: boolean;
  requiredWhen: RequiredWhen | null;
  assignee: { id: string; name: string | null } | null;
  dependencies: string[];
};

export type RoutineParticipantDTO = {
  id: string;
  userId: string;
  role: RoutineRole;
  joinedAt: string;
  user: { id: string; name: string | null; avatarUrl: string | null };
};

export type RoutineRunTaskDTO = {
  id: string;
  routineTaskId: string;
  title: string;
  isCompleted: boolean;
  completedAt: string | null;
  completedById: string | null;
  completionData: Record<string, unknown> | null;
  completionStatus: string | null;
  completedBy: { id: string; name: string | null } | null;
};

export type RoutineRunDTO = {
  id: string;
  routineId: string;
  status: RoutineRunStatus;
  scheduledAt: string;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  runTasks: RoutineRunTaskDTO[];
  progress: { total: number; completed: number };
};

export type RoutineDTO = {
  id: string;
  workspaceId: string;
  creatorId: string;
  name: string;
  description: string | null;
  frequency: string;
  interval: number;
  daysOfWeek: number[];
  dayOfMonth: number | null;
  monthOfYear: number | null;
  priority: string;
  isActive: boolean;
  startDate: string;
  endDate: string | null;
  nextRunAt: string | null;
  timezone: string;
  runHour: number | null;
  runMinute: number | null;
  color: string | null;
  createdAt: string;
  updatedAt: string;
  tasks: RoutineTaskDTO[];
  participants: RoutineParticipantDTO[];
  creator: { id: string; name: string | null };
  _count?: { runs: number };
};

/** One participant as the routines LIST needs them.
 *
 *  Deliberately narrower than `RoutineParticipantDTO`: filtering needs only
 *  identity and something to label a picker with. Role, joinedAt, email and
 *  avatar are not needed, and the list should not disclose more about people
 *  than the user could already see. */
export type RoutineListParticipantDTO = {
  userId: string;
  name: string | null;
};

export type RoutineListDTO = Omit<RoutineDTO, "tasks" | "participants"> & {
  taskCount: number;
  participantCount: number;
  /** Who takes part. `participantCount` alone cannot answer "is this mine?",
   *  which the "Mine" and by-participant filters both need. */
  participants: RoutineListParticipantDTO[];
  lastRun: { status: RoutineRunStatus; completedAt: string | null } | null;
};
