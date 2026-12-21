import { z } from "zod";
import { configField, defineAction } from "../define.js";
import { IdSchema } from "../triggers/common.js";
import { TemplateTextSchema } from "./common.js";

// Project actions (contracts/catalogue.md "Other actions").

export const projectCreateFromTemplate = defineAction({
  type: "project.create_from_template",
  label: "Create project from template",
  category: "project",
  configSchema: z.object({ templateId: IdSchema, name: TemplateTextSchema }),
  configFields: [
    configField("templateId", "Project template", "projectTemplate", true),
    configField("name", "Project name", "templateText", true),
  ],
  outsideEffect: true,
  describe: (config) => `Create a project named “${config.name}” from a template`,
});
