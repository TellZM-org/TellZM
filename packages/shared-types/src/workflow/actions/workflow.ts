import { z } from "zod";
import { configField, defineAction } from "../define.js";
import { IdSchema } from "../triggers/common.js";

// Running another workflow (contracts/catalogue.md "Other actions"). The effect
// depends on the target, so the column's "depends" is recorded as outside effect: true.

export const workflowRun = defineAction({
  type: "workflow.run",
  label: "Run another workflow",
  category: "workflow",
  configSchema: z.object({ workflowId: IdSchema }),
  configFields: [configField("workflowId", "Workflow", "workflow", true)],
  outsideEffect: true,
  // The canvas shows the workflow's name; the catalogue only knows its id.
  describe: (config) => `Run the workflow ${config.workflowId}`,
});
