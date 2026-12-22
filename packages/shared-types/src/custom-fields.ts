import { z } from "zod";

export const CreateCustomFieldSchema = z.object({
  name: z.string().min(1).max(100),
  type: z.enum(["TEXT", "NUMBER", "DATE", "SELECT", "MULTI_SELECT", "CHECKBOX", "URL", "PERSON"]),
  config: z.record(z.string(), z.unknown()).optional(),
  isRequired: z.boolean().optional(),
  sortOrder: z.number().optional(),
});

export type CreateCustomFieldInput = z.output<typeof CreateCustomFieldSchema>;

export const UpdateCustomFieldSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  isRequired: z.boolean().optional(),
  sortOrder: z.number().optional(),
});

export type UpdateCustomFieldInput = z.output<typeof UpdateCustomFieldSchema>;

export const ReorderCustomFieldsSchema = z.object({
  fields: z.array(z.object({ id: z.string(), sortOrder: z.number() })).min(1),
});

export type ReorderCustomFieldsInput = z.output<typeof ReorderCustomFieldsSchema>;

export const SetCustomFieldValueSchema = z.object({
  value: z.unknown().optional(),
});

export type SetCustomFieldValueInput = z.output<typeof SetCustomFieldValueSchema>;

export const BulkSetCustomFieldValuesSchema = z.object({
  values: z.array(z.object({
    taskId: z.string(),
    value: z.unknown().optional(),
  })).min(1),
});

export type BulkSetCustomFieldValuesInput = z.output<typeof BulkSetCustomFieldValuesSchema>;

export type CustomFieldDTO = {
  id: string;
  projectId: string;
  name: string;
  type: string;
  config: unknown;
  sortOrder: number;
  isRequired: boolean;
  createdAt: string;
};

export type CustomFieldValueDTO = {
  id: string;
  customFieldId: string;
  taskId: string;
  value: unknown;
  updatedAt: string;
};
