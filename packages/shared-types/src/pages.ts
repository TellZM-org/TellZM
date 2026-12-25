import { z } from "zod";
import { storedFileAddressSchema } from "./file-url.js";

// ─── Block Types ─────────────────────────────────────────────

export const BLOCK_TYPES = [
  "paragraph",
  "heading",
  "bulletListItem",
  "numberedListItem",
  "checkListItem",
  "codeBlock",
  "image",
  "video",
  "file",
  "table",
  "divider",
  "callout",
  "quote",
  "toggle",
  "embed",
  "bookmark",
  "equation",
  "columnList",
  "column",
  "tableOfContents",
  "pageMention",
  "taskMention",
  "form",
  "progress",
  "guidance",
  "scorecard",
  "gate",
  "button",
  "formula",
  "whiteboard",
  "whiteboard_embed",
  "diagram",
  "diagram_embed",
] as const;

export type BlockType = (typeof BLOCK_TYPES)[number];

// ─── Zod Schemas ─────────────────────────────────────────────

export const CreatePageSchema = z.object({
  workspaceId: z.string(),
  parentPageId: z.string().optional(),
  projectId: z.string().optional(),
  spaceId: z.string().optional(),
  title: z.string().max(500).optional(),
  icon: z.string().max(40).nullable().optional(),
  coverImageUrl: storedFileAddressSchema.nullable().optional(),
  status: z.enum(["draft", "published", "archived"]).optional(),
  properties: z.record(z.string(), z.unknown()).optional(),
  sortOrder: z.number().optional(),
});
export type CreatePageInput = z.infer<typeof CreatePageSchema>;

export const UpdatePageSchema = z.object({
  title: z.string().max(500).optional(),
  icon: z.string().max(40).nullable().optional(),
  coverImageUrl: storedFileAddressSchema.nullable().optional(),
  parentPageId: z.string().nullable().optional(),
  projectId: z.string().nullable().optional(),
  spaceId: z.string().nullable().optional(),
  status: z.enum(["draft", "published", "archived"]).optional(),
  properties: z.record(z.string(), z.unknown()).optional(),
  sortOrder: z.number().optional(),
  // Optional Company assignment (filter tag, not access gate) — see spec §6
  assignedToCompanyId: z.string().nullable().optional(),
});
export type UpdatePageInput = z.infer<typeof UpdatePageSchema>;

export const CreateBlockSchema = z.object({
  type: z.enum(BLOCK_TYPES),
  content: z.unknown().optional(),
  props: z.record(z.string(), z.unknown()).optional(),
  parentBlockId: z.string().nullable().optional(),
  position: z.number(),
  direction: z.enum(["auto", "ltr", "rtl"]).optional(),
});
export type CreateBlockInput = z.infer<typeof CreateBlockSchema>;

export const UpdateBlockSchema = z.object({
  type: z.enum(BLOCK_TYPES).optional(),
  content: z.unknown().optional(),
  props: z.record(z.string(), z.unknown()).optional(),
  parentBlockId: z.string().nullable().optional(),
  position: z.number().optional(),
  direction: z.enum(["auto", "ltr", "rtl"]).optional(),
});
export type UpdateBlockInput = z.infer<typeof UpdateBlockSchema>;

export const ReorderBlocksSchema = z.object({
  blocks: z.array(
    z.object({
      id: z.string(),
      position: z.number(),
      parentBlockId: z.string().nullable().optional(),
    })
  ),
});
export type ReorderBlocksInput = z.infer<typeof ReorderBlocksSchema>;

/**
 * `PUT /pages/:pageId/document` (spec 079): the whole page as the editor holds it,
 * written when `baseVersion` is still the page's `contentVersion`. A block is
 * either content or `{ id, opaque: true }` for a row the editor holds opaque.
 */
export const SaveDocumentSchema = z
  .object({
    baseVersion: z.number().int().min(0),
    blocks: z.array(
      z.union([
        z
          .object({
            id: z.string().min(1),
            type: z.string(),
            content: z.unknown().optional(),
            props: z.record(z.string(), z.unknown()),
            direction: z.enum(["auto", "ltr", "rtl"]).optional(),
          })
          .strict(),
        // A row the document cannot hold (an opaque island): kept as it is stored, only its position follows
        // the document. An id that is not a row of this page is ignored (R-D17).
        z.object({ id: z.string().min(1), opaque: z.literal(true) }).strict(),
      ]),
    ),
  })
  .strict();
export type SaveDocumentInput = z.infer<typeof SaveDocumentSchema>;

export const GrantPagePermissionSchema = z.object({
  subjectType: z.enum(["user", "team", "workspace"]),
  subjectId: z.string(),
  level: z.enum(["view", "comment", "edit", "full"]),
});
export type GrantPagePermissionInput = z.infer<
  typeof GrantPagePermissionSchema
>;

/** Left out means unchanged. A page above takes its project along; `projectId` counts only for a page without one. */
export const MovePageSchema = z.object({
  parentPageId: z.string().nullable().optional(),
  projectId: z.string().nullable().optional(),
  spaceId: z.string().nullable().optional(),
  sortOrder: z.number().optional(),
});
export type MovePageInput = z.infer<typeof MovePageSchema>;

export const BatchBlockOperationSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("insert"), data: CreateBlockSchema }),
  z.object({ op: z.literal("update"), blockId: z.string(), data: UpdateBlockSchema }),
  z.object({ op: z.literal("delete"), blockId: z.string() }),
]);
export type BatchBlockOperation = z.infer<typeof BatchBlockOperationSchema>;

export const BatchBlocksSchema = z.object({
  operations: z.array(BatchBlockOperationSchema).min(1).max(200),
});
export type BatchBlocksInput = z.infer<typeof BatchBlocksSchema>;

export const CreatePageCommentSchema = z.object({
  blockId: z.string().nullable().optional(),
  content: z.unknown().optional(),
  parentCommentId: z.string().nullable().optional(),
});
export type CreatePageCommentInput = z.infer<typeof CreatePageCommentSchema>;

export const PageSearchSchema = z.object({
  query: z.string().min(1).max(500),
  status: z.enum(["draft", "published", "archived"]).optional(),
  ownerId: z.string().optional(),
  projectId: z.string().optional(),
  limit: z.number().min(1).max(100).optional(),
});
export type PageSearchInput = z.infer<typeof PageSearchSchema>;

// ─── DTOs ────────────────────────────────────────────────────

export type PageBlockDTO = {
  id: string;
  pageId: string;
  parentBlockId: string | null;
  type: BlockType;
  content: unknown;
  props: Record<string, unknown>;
  position: number;
  direction: string;
  createdById: string;
  updatedById: string | null;
  createdAt: string;
  updatedAt: string;
  childBlocks?: PageBlockDTO[];
};

export type PageDTO = {
  id: string;
  workspaceId: string;
  parentPageId: string | null;
  projectId: string | null;
  spaceId: string | null;
  title: string;
  icon: string | null;
  coverImageUrl: string | null;
  ownerId: string;
  status: string;
  properties: Record<string, unknown>;
  sortOrder: number;
  assignedToCompanyId: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  deletedById: string | null;
  /** Incremented by every write of the page's blocks (spec 079). */
  contentVersion: number;
  /**
   * Whether the caller may edit the page's content: `checkPageAccess(edit)`.
   * Filled by `GET /pages/:pageId` only (spec 079 T029); absent on lists. The
   * editor opens read-only when it is not `true`; the routes still refuse.
   */
  canEdit?: boolean;
  blocks?: PageBlockDTO[];
  childPages?: PageDTO[];
  ownerName?: string;
  ownerAvatarUrl?: string | null;
};

export type PagePermissionDTO = {
  id: string;
  pageId: string;
  subjectType: string;
  subjectId: string;
  level: string;
  grantedById: string;
  grantedByName?: string;
  createdAt: string;
};

export type PageBacklinkDTO = {
  id: string;
  sourcePageId: string;
  targetPageId: string;
  sourceBlockId: string;
  sourcePageTitle?: string;
  createdAt: string;
};

export type PageCommentDTO = {
  id: string;
  pageId: string;
  blockId: string | null;
  authorId: string;
  authorName?: string;
  authorAvatarUrl?: string | null;
  content: unknown;
  parentCommentId: string | null;
  replies?: PageCommentDTO[];
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
};
