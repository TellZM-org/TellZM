import { defineTrigger } from "../define.js";
import { NoConfigSchema, surface } from "./common.js";

// The project-created trigger (contracts/catalogue.md "Other triggers"). Item: project.
// No settings. Values are under `project.*`.

export const projectCreated = defineTrigger({
  type: "project.created",
  label: "Project created",
  category: "project",
  itemKind: "project",
  configSchema: NoConfigSchema,
  configFields: [],
  ...surface([{ path: "project.*", label: "Project value", kind: "text" }]),
  matches: () => true,
  describe: () => "When a project is created",
  firesFrom: ["project.service create", "template instantiation"],
});
