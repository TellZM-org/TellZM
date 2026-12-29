import { z } from "zod";

export type DeletedItemDTO = {
  id: string;
  entityType: string;
  title: string;
  workspaceId: string;
  workspaceName: string;
  deletedAt: string;
  daysUntilPurge: number;
  deletedBy?: { id: string; name: string | null; email: string } | null;
  createdBy?: { id: string; name: string | null; email: string } | null;
  parentInfo?: { id: string; title: string; entityType: string } | null;
  /** False when the role does not let the person bring it back (spec 088). */
  mayRestore: boolean;
};

export type DeletedItemsResponse = {
  items: DeletedItemDTO[];
  total: number;
};

export type RestoreResponse = {
  restored: boolean;
  entityType: string;
  id: string;
};

export const DeletedItemsFilterSchema = z.object({
  type: z.enum(["task", "project", "section", "comment", "checklist_item", "attachment", "routine", "routine_task", "report", "report_widget", "page"]).optional(),
  search: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(200).default(50),
  offset: z.number().int().min(0).default(0),
});

export type DeletedItemsFilter = z.infer<typeof DeletedItemsFilterSchema>;
