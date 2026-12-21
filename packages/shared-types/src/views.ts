import { z } from "zod";

export type ColumnConfigDTO = {
  key: string;
  visible: boolean;
  width?: number;
  label: string;
  type: "builtin" | "custom";
  fieldType?: string;
};

export type ViewColumnsDTO = {
  columns: ColumnConfigDTO[];
};

export type BoardDefaultSection = {
  name: string;
  color: string;
  order: number;
};

export type BoardDefaultsDTO = {
  sections: BoardDefaultSection[];
};

export const SaveColumnsSchema = z.object({
  columns: z.array(z.object({
    key: z.string(),
    visible: z.boolean(),
    width: z.number().optional(),
  })),
});

export type SaveColumnsInput = z.output<typeof SaveColumnsSchema>;

export const SaveBoardDefaultsSchema = z.object({
  sections: z.array(z.object({
    name: z.string().min(1).max(100),
    color: z.string().max(20),
    order: z.number(),
  })),
});

export type SaveBoardDefaultsInput = z.output<typeof SaveBoardDefaultsSchema>;
