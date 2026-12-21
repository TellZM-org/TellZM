import { z } from "zod";

export const CreateSectionSchema = z.object({
  name: z.string().min(1).max(100),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  sortOrder: z.number().optional(),
  parentSectionId: z.string().nullable().optional(),
  isMilestone: z.boolean().optional(),
});

export type CreateSectionInput = z.infer<typeof CreateSectionSchema>;

export const UpdateSectionSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
  isCollapsed: z.boolean().optional(),
  parentSectionId: z.string().nullable().optional(),
  isMilestone: z.boolean().optional(),
  description: z.string().max(5000).nullable().optional(),
  startDate: z.string().nullable().optional(),
  dueDate: z.string().nullable().optional(),
  assigneeId: z.string().nullable().optional(),
  estimateMinutes: z.number().int().min(0).nullable().optional(),
  teamId: z.string().nullable().optional(),
});

export type UpdateSectionInput = z.infer<typeof UpdateSectionSchema>;

export const ReorderSectionsSchema = z.object({
  sections: z.array(z.object({
    id: z.string(),
    sortOrder: z.number(),
  })).min(1),
});

export type ReorderSectionsInput = z.infer<typeof ReorderSectionsSchema>;

export type SectionDTO = {
  id: string;
  projectId: string;
  name: string;
  color: string | null;
  sortOrder: number;
  isCollapsed: boolean;
  createdAt: string;
  updatedAt: string;
  _count: { tasks: number };
};
