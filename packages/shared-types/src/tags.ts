import { z } from "zod";

export const CreateTagSchema = z.object({
  name: z.string().min(1).max(50),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
});

export type CreateTagInput = z.output<typeof CreateTagSchema>;

export type TagDTO = {
  id: string;
  workspaceId: string;
  name: string;
  color: string;
};
