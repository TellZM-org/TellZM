import { z } from "zod";
import type { FieldValue } from "./base.js";
import { SpaceBehaviourConfigSchema, type SpaceBehaviourConfig } from "./space-config.js";

export const CreateSpaceSchema = z.object({
  name: z.string().min(1).max(100),
  slug: z.string().min(1).max(100).regex(/^[a-z0-9-]+$/).optional(),
  icon: z.string().max(40).nullable().optional(),
  color: z.string().max(10).nullable().optional(),
  description: z.string().max(2000).nullable().optional(),
  templateId: z.string().optional(),
  categories: z.array(z.object({
    id: z.string(),
    name: z.string(),
    color: z.string().optional(),
  })).optional(),
});
export type CreateSpaceInput = z.infer<typeof CreateSpaceSchema>;

export const UpdateSpaceSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  icon: z.string().max(40).nullable().optional(),
  color: z.string().max(10).nullable().optional(),
  description: z.string().max(2000).nullable().optional(),
  categories: z.array(z.object({
    id: z.string(),
    name: z.string(),
    color: z.string().optional(),
  })).optional(),
  defaultView: z.enum(["list", "board", "table"]).optional(),
  boardGroupByFieldId: z.string().nullable().optional(),
  /** Validated at the edge so a malformed write is rejected rather than
   *  silently degrading to defaults on every later read. */
  config: SpaceBehaviourConfigSchema.optional(),
});
export type UpdateSpaceInput = z.infer<typeof UpdateSpaceSchema>;

/** A user referenced with `@` inside a comment. Persisted alongside the text
 *  so readers can render the highlight and the API knows who to notify without
 *  re-parsing free text. */
export const SpaceMentionSchema = z.object({
  userId: z.string().min(1),
  name: z.string().min(1).max(200),
});
export type SpaceMention = z.infer<typeof SpaceMentionSchema>;

/** Comment body. Legacy comments were stored as a bare string; new ones use
 *  the object form so mentions travel with the text. Readers handle both. */
export type SpaceCommentContent = {
  text: string;
  mentions?: SpaceMention[];
};

export const CreateSpaceCommentSchema = z.object({
  content: z.unknown().refine((value) => value !== undefined && value !== null && value !== "", "A comment needs content"),
  parentCommentId: z.string().optional(),
  /** Users `@`-mentioned in `content`. The API keeps only those who are active
   *  members of the space's workspace before notifying. */
  mentionedUserIds: z.array(z.string()).max(50).optional(),
});
export type CreateSpaceCommentInput = z.infer<typeof CreateSpaceCommentSchema>;

export const SpaceRoleSchema = z.object({
  subjectType: z.enum(["user", "team"]),
  subjectId: z.string(),
  role: z.enum(["viewer", "contributor", "manager"]),
});
export type SpaceRoleInput = z.infer<typeof SpaceRoleSchema>;

export type SpaceDTO = {
  id: string;
  workspaceId: string;
  tableId: string;
  name: string;
  slug: string;
  description: string | null;
  icon: string | null;
  color: string | null;
  categories: Array<{ id: string; name: string; color?: string }>;
  /** Presentation and behaviour. Always present and total — an unconfigured
   *  space resolves to DEFAULT_SPACE_BEHAVIOUR, so consumers never fall back. */
  behaviour: SpaceBehaviourConfig;
  contentTypes: SpaceContentTypeDTO[];
  defaultView: string;
  boardGroupByFieldId: string | null;
  entryCount: number;
  unreadCount?: number;
  createdAt: string;
};

export type SpaceRoleLevel = "viewer" | "contributor" | "manager";

/** What the signed-in person may do in a space. Reading, reacting, voting and following are open to everyone who sees it. */
export type SpaceViewerAccessDTO = {
  /** Null for a workspace member without a role in this space. */
  role: SpaceRoleLevel | null;
  /** Create entries, comment, tag, link. */
  canContribute: boolean;
  canManage: boolean;
};

type SpaceEntryOwner = { createdById?: string | null; values: Record<string, FieldValue> };

function isAssigned(values: Record<string, FieldValue>, fields: Array<{ id: string; type: string }>, userId: string): boolean {
  return fields.some((field) => {
    if (field.type !== "user") return false;
    const value: unknown = values[field.id];
    const people: unknown[] = Array.isArray(value) ? value : [value];
    return people.some(
      (person) => typeof person === "object" && person !== null && "userId" in person && person.userId === userId,
    );
  });
}

/** A manager changes any entry; a contributor the ones they created or are assigned to. */
export function maySpaceEntryBeEditedBy(
  access: SpaceViewerAccessDTO,
  entry: SpaceEntryOwner,
  fields: Array<{ id: string; type: string }>,
  userId: string,
): boolean {
  if (access.canManage) return true;
  return access.canContribute && (entry.createdById === userId || isAssigned(entry.values, fields, userId));
}

/** A manager deletes any entry; a contributor the ones they created. */
export function maySpaceEntryBeDeletedBy(access: SpaceViewerAccessDTO, entry: SpaceEntryOwner, userId: string): boolean {
  return access.canManage || (access.canContribute && entry.createdById === userId);
}

export type SpaceCommentDTO = {
  id: string;
  entryId: string;
  authorId: string;
  authorName: string | null;
  /** Not sent any more: addresses stand only in the lists of people (spec 088). */
  authorEmail?: string;
  content: unknown;
  parentCommentId: string | null;
  createdAt: string;
  replies?: SpaceCommentDTO[];
};

export type SpaceRoleDTO = {
  id: string;
  spaceId: string;
  subjectType: string;
  subjectId: string;
  subjectName: string;
  role: string;
};

export type SpaceTemplateDTO = {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  icon: string | null;
  isSystem: boolean;
  fieldCount: number;
};

/**
 * Partial override of a field's config, scoped to a specific content type.
 * Only select / multi_select fields are supported. When set on a content
 * type, the override is layered on top of the base field's config when
 * rendering entry editors / pickers for entries of that content type.
 */
export type ContentTypeFieldOverride = {
  options?: Array<{ id: string; label: string; color: string }>;
  sourceTableId?: string;
  sourceLabelFieldId?: string;
  optionsMode?: "inline" | "linked";
};

export type SpaceContentTypeDTO = {
  id: string;
  spaceId: string;
  name: string;
  icon: string | null;
  color: string | null;
  fieldIds: string[];
  fieldOverrides: Record<string, ContentTypeFieldOverride>;
  sortOrder: number;
};

export const CreateSpaceContentTypeSchema = z.object({
  name: z.string().min(1).max(100),
  icon: z.string().max(40).nullable().optional(),
  color: z.string().max(10).nullable().optional(),
  fieldIds: z.array(z.string()).optional(),
});
export type CreateSpaceContentTypeInput = z.infer<typeof CreateSpaceContentTypeSchema>;

export const UpdateSpaceContentTypeSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  icon: z.string().max(40).nullable().optional(),
  color: z.string().max(10).nullable().optional(),
  fieldIds: z.array(z.string()).optional(),
  sortOrder: z.number().int().optional(),
});
export type UpdateSpaceContentTypeInput = z.infer<typeof UpdateSpaceContentTypeSchema>;
