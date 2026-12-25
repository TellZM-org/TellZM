import { z } from "zod";
import type { CapabilityScope } from "./permissions.js";

// Who sees which project (spec 086). The rule itself stands in the API, `services/project-access/`.

/** The value of the role setting "View Projects". */
export type ProjectScope = CapabilityScope;

/** Why somebody sees a project. */
export type ProjectAccessReason = "owner" | "member" | "role" | "team" | "grant";

/** One person of the workspace and what they see of a project (`GET /projects/:projectId/people`). */
export type ProjectPerson = {
  userId: string;
  name: string | null;
  avatarUrl: string | null;
  /** Only for people who may see the members of the workspace. */
  email?: string;
  sees: "project" | "assigned_tasks_only" | "nothing";
  because: ProjectAccessReason[];
  /** False when the role of the person shows no projects at all. */
  canBeAssigned: boolean;
};

/** How a task is open to the person who asks for it. */
export type TaskAccessVia = "project" | "assignment";

// ─── The overview before a change that closes projects ───────────────────────

export type AccessLossPerson = {
  userId: string;
  name: string | null;
  /** Projects that stay open. */
  keeps: number;
  /** Ids of the projects that close and that the asking person can open. */
  closes: string[];
  /** Number of the others that close. */
  closesHidden: number;
  /** Assigned tasks in the closing projects that stay open to the person. */
  assignedTasksKept: number;
  /** Assigned tasks that close, too: under "None" nobody sees tasks through an assignment. */
  assignedTasksClosed: number;
};

/** `error.details` of a 409 `ACCESS_LOSS`. */
export type AccessLoss = {
  /** Repeated by the confirmation, so that exactly what was shown is what happens. */
  fingerprint: string;
  people: AccessLossPerson[];
  projects: { id: string; name: string }[];
  /** Number of closing projects that the asking person cannot open. */
  hiddenProjects: number;
};

/** The part that confirms a change after `ACCESS_LOSS`: in the body, for DELETE in the query. */
export const ConfirmAccessLossSchema = z.object({
  confirmAccessLoss: z.string().min(1).max(128).optional(),
});
export type ConfirmAccessLossInput = z.output<typeof ConfirmAccessLossSchema>;
