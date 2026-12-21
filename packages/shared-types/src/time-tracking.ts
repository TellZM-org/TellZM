import { z } from "zod";

export const CreateTimeEntrySchema = z.object({
  duration: z.number().int().min(1), // minutes
  description: z.string().max(500).optional(),
  startedAt: z.string().datetime().optional(),
  endedAt: z.string().datetime().optional(),
});

export type CreateTimeEntryInput = z.output<typeof CreateTimeEntrySchema>;

export type TimeEntryDTO = {
  id: string;
  taskId: string;
  userId: string;
  duration: number;
  description: string | null;
  startedAt: string | null;
  endedAt: string | null;
  createdAt: string;
  user: { id: string; name: string | null; avatarUrl: string | null };
};

export type TaskTimeTrackingDTO = {
  totalMinutes: number;
  entries: TimeEntryDTO[];
  byUser: { userId: string; name: string | null; totalMinutes: number }[];
};
