import { z } from "zod";

// Bucket entity types that can be assigned
export const BucketEntityTypeEnum = z.enum(["PROJECT", "TASK", "ROUTINE", "DATA_TABLE", "GTD_RECORD", "SECTION"]);
export type BucketEntityType = z.output<typeof BucketEntityTypeEnum>;

// Bucket CRUD schemas
export const CreateBucketSchema = z.object({
  name: z.string().min(1).max(100),
  color: z.string().max(20).optional(),
});
export type CreateBucketInput = z.output<typeof CreateBucketSchema>;

export const UpdateBucketSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  color: z.string().max(20).nullable().optional(),
  sortOrder: z.number().optional(),
});
export type UpdateBucketInput = z.output<typeof UpdateBucketSchema>;

// Assignment schemas
export const AssignBucketSchema = z.object({
  bucketId: z.string(),
  items: z.array(z.object({
    entityType: BucketEntityTypeEnum,
    entityId: z.string(),
  })).min(1),
});
export type AssignBucketInput = z.output<typeof AssignBucketSchema>;

export const RemoveAssignmentSchema = z.object({
  items: z.array(z.object({
    entityType: BucketEntityTypeEnum,
    entityId: z.string(),
  })).min(1),
});
export type RemoveAssignmentInput = z.output<typeof RemoveAssignmentSchema>;

// Mapping rule schemas
export const CreateBucketRuleSchema = z.object({
  bucketId: z.string(),
  conditionType: z.literal("TAG"),
  conditionValue: z.string().min(1),
});
export type CreateBucketRuleInput = z.output<typeof CreateBucketRuleSchema>;

export const UpdateBucketRuleSchema = z.object({
  bucketId: z.string().optional(),
  conditionValue: z.string().min(1).optional(),
  sortOrder: z.number().optional(),
});
export type UpdateBucketRuleInput = z.output<typeof UpdateBucketRuleSchema>;

// DTOs
export type BucketDTO = {
  id: string;
  name: string;
  color: string | null;
  sortOrder: number;
  assignmentCount: number;
};

export type BucketAssignmentDTO = {
  id: string;
  bucketId: string;
  bucketName: string;
  bucketColor: string | null;
  entityType: BucketEntityType;
  entityId: string;
  isExplicit: boolean;
};

export type EffectiveBucketDTO = {
  bucketId: string | null;
  bucketName: string | null;
  bucketColor: string | null;
  source: "explicit" | "inherited" | "rule" | "none";
};

export type BucketGroupItem = {
  entityType: BucketEntityType;
  entityId: string;
  title: string;
  workspaceId: string;
  workspaceName: string;
  workspaceSlug: string;
  status?: string;
  priority?: string;
  dueDate?: string | null;
  slug?: string;
  source?: "explicit" | "inherited" | "rule" | "none";
};

export type BucketGroupDTO = {
  bucket: { id: string; name: string; color: string | null } | null;
  items: BucketGroupItem[];
};

export type BucketGroupedResponse = {
  groups: BucketGroupDTO[];
};

export type BucketMappingRuleDTO = {
  id: string;
  bucketId: string;
  bucketName: string;
  conditionType: string;
  conditionValue: string;
  sortOrder: number;
};
