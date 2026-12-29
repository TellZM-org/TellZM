import { z } from "zod";

export const TeamMemberRoleEnum = z.enum(["LEAD", "MEMBER"]);
export type TeamMemberRole = z.output<typeof TeamMemberRoleEnum>;

export const CreateTeamSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  color: z.string().max(20).optional(),
});
export type CreateTeamInput = z.output<typeof CreateTeamSchema>;

export const UpdateTeamSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(500).nullable().optional(),
  color: z.string().max(20).nullable().optional(),
  leadId: z.string().nullable().optional(),
});
export type UpdateTeamInput = z.output<typeof UpdateTeamSchema>;

export const AddTeamMemberSchema = z.object({
  userId: z.string(),
  role: TeamMemberRoleEnum.default("MEMBER"),
});
export type AddTeamMemberInput = z.output<typeof AddTeamMemberSchema>;

export type TeamMemberDTO = {
  id: string;
  userId: string;
  role: TeamMemberRole;
  joinedAt: string;
  user: { id: string; name: string | null; email: string; avatarUrl: string | null };
};

export type TeamDTO = {
  id: string;
  workspaceId: string;
  name: string;
  description: string | null;
  leadId: string | null;
  color: string | null;
  createdAt: string;
  updatedAt: string;
  members: TeamMemberDTO[];
  lead: { id: string; name: string | null; email: string } | null;
};

export type TeamListDTO = {
  id: string;
  name: string;
  description: string | null;
  leadId: string | null;
  color: string | null;
  memberCount: number;
  lead: { id: string; name: string | null; email: string } | null;
};

// ─── Team Dashboard DTOs ──────────────────────────────────────

export type TeamMemberWorkloadDTO = {
  id: string;
  name: string | null;
  email: string;
  avatarUrl: string | null;
  openTasks: number;
  overdueTasks: number;
  inProgressTasks: number;
  isOverloaded: boolean;
  currentFocus: {
    id: string;
    title: string;
    projectName: string;
    status: string;
    updatedAt: string;
  } | null;
};

export type TeamActivityDTO = {
  id: string;
  type: string;
  taskId: string;
  taskTitle: string;
  actorName: string | null;
  actorAvatarUrl: string | null;
  before?: string;
  after?: string;
  createdAt: string;
};

export type TeamDashboardDTO = {
  team: { id: string; name: string; description: string | null; color: string | null; leadId: string | null };
  members: TeamMemberWorkloadDTO[];
  summary: {
    totalTasks: number;
    openTasks: number;
    inProgressTasks: number;
    doneTasks: number;
    overdueTasks: number;
  };
  projectBreakdown: {
    projectId: string;
    projectName: string;
    projectColor: string | null;
    taskCount: number;
    doneCount: number;
    overdueCount: number;
  }[];
  activity: TeamActivityDTO[];
  /** Whether the person may pin and unpin tasks here: a lead of the team, an owner or admin of the workspace. */
  mayPin: boolean;
  pinnedTasks: {
    id: string;
    taskId: string;
    title: string;
    projectName: string;
    status: string;
    priority: string;
    pinnedBy: string;
    pinnedAt: string;
  }[];
  blockers: {
    id: string;
    title: string;
    projectName: string;
    assigneeName: string | null;
    status: string;
  }[];
};

export type TeamAnalyticsDTO = {
  weeklyCompleted: { week: string; count: number }[];
  velocity: { week: string; average: number }[];
  memberContributions: {
    userId: string;
    name: string | null;
    avatarUrl: string | null;
    tasksCompleted: number;
    tasksCreated: number;
    commentsCount: number;
  }[];
  averageCompletionDays: number | null;
};
