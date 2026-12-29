import { z } from "zod";
import { updateOf } from "./update-of.js";

// ─── Project Document (PMO) ─────────────────────────────────

export type ProjectDocumentSection = {
  key: string;
  title: string;
  content: string;
};

/**
 * PMO-standard project document sections. Seeded onto every project's
 * `documentSections` JSON the first time the doc is read. Admin-editable
 * from the project settings page.
 */
export const DEFAULT_PMO_SECTIONS: ProjectDocumentSection[] = [
  { key: "executive_summary", title: "Executive Summary", content: "" },
  { key: "objectives", title: "Goals & Objectives", content: "" },
  { key: "scope", title: "Scope (In Scope / Out of Scope)", content: "" },
  { key: "stakeholders", title: "Stakeholders", content: "" },
  { key: "deliverables", title: "Deliverables", content: "" },
  { key: "timeline", title: "Timeline & Milestones", content: "" },
  { key: "budget", title: "Budget & Resources", content: "" },
  { key: "success_criteria", title: "Success Criteria", content: "" },
  { key: "risks", title: "Risks & Assumptions", content: "" },
  { key: "communication", title: "Communication Plan", content: "" },
  { key: "approvals", title: "Approvals & Sign-off", content: "" },
];

export const ProjectDocumentSectionSchema = z.object({
  key: z.string().min(1).max(80),
  title: z.string().min(1).max(200),
  content: z.string().max(50000),
});

export const UpdateProjectDocumentSchema = z.object({
  sections: z.array(ProjectDocumentSectionSchema).max(40),
});
export type UpdateProjectDocumentInput = z.infer<typeof UpdateProjectDocumentSchema>;

export const CreateProjectSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(5000).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  icon: z.string().max(50).optional(),
  defaultView: z.enum(["BOARD", "LIST", "TABLE", "TIMELINE", "CALENDAR"]).optional(),
  templateId: z.string().optional(),
  // User-input deadline (YYYY-MM-DD or full ISO). Stored on Project.endDate;
  // the forecast due date is computed separately as MAX(task.dueDate).
  endDate: z.string().nullable().optional(),
  startDate: z.string().nullable().optional(),
  // Feature #6 — optionally create the project already linked to a Space.
  spaceId: z.string().optional(),
});

export type CreateProjectInput = z.infer<typeof CreateProjectSchema>;

export const UpdateProjectSchema = updateOf(CreateProjectSchema).extend({
  // Optional Company assignment (filter tag, not access gate) — see spec §6
  assignedToCompanyId: z.string().nullable().optional(),
  teamId: z.string().nullable().optional(),
});

export type UpdateProjectInput = z.infer<typeof UpdateProjectSchema>;

const ProjectMemberRoleSchema = z.enum(["OWNER", "ADMIN", "MEMBER", "GUEST"]);
export const AddProjectMemberSchema = z.object({ userId: z.string().min(1), role: ProjectMemberRoleSchema.optional() });
export const UpdateProjectMemberSchema = z.object({ role: ProjectMemberRoleSchema });

export const MoveProjectSchema = z.object({
  sortOrder: z.number(),
});

export type MoveProjectInput = z.infer<typeof MoveProjectSchema>;

// ─── Project Views ───────────────────────────────────────────

export const CreateProjectViewSchema = z.object({
  name: z.string().min(1).max(200),
  type: z.enum(["BOARD", "LIST", "TABLE", "TIMELINE", "CALENDAR"]),
  config: z.record(z.string(), z.unknown()).optional().default({}),
  isDefault: z.boolean().optional().default(false),
  sortOrder: z.number().optional().default(0),
});

export type CreateProjectViewInput = z.infer<typeof CreateProjectViewSchema>;

export const UpdateProjectViewSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  isDefault: z.boolean().optional(),
  sortOrder: z.number().optional(),
});

export type UpdateProjectViewInput = z.infer<typeof UpdateProjectViewSchema>;

export type ProjectViewDTO = {
  id: string;
  projectId: string;
  name: string;
  type: string;
  config: Record<string, unknown>;
  isDefault: boolean;
  sortOrder: number;
  createdAt: string;
};

export type ProjectDTO = {
  id: string;
  workspaceId: string;
  name: string;
  description: string | null;
  color: string | null;
  icon: string | null;
  status: string;
  defaultView: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  _count: { sections: number; tasks: number };
};
