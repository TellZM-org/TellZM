import { z } from "zod";
import { configField, defineAction } from "../define.js";
import { IdSchema } from "../triggers/common.js";
import { TemplateTextSchema } from "./common.js";

// Page actions (contracts/catalogue.md "Other actions").

export const pageCreate = defineAction({
  type: "page.create",
  label: "Create page",
  category: "page",
  configSchema: z.object({
    parentPageId: IdSchema.optional(),
    projectId: IdSchema.optional(),
    title: TemplateTextSchema,
    templateId: IdSchema.optional(),
  }),
  configFields: [
    configField("parentPageId", "Parent page", "page", false),
    configField("projectId", "Project", "project", false),
    configField("title", "Title", "templateText", true),
    configField("templateId", "Page template", "pageTemplate", false),
  ],
  outsideEffect: true,
  describe: (config) => `Create a page titled “${config.title}”`,
});
