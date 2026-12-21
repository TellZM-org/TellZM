// The workflow catalogue (spec 080, R1). Exported as `workflowV2` from the package
// root until the old `workflow.ts` types are replaced by a later change.
export * from "./fields.js";
export * from "./conditions.js";
export * from "./placeholders.js";
export * from "./schedule.js";
export * from "./steps.js";
export * from "./definition.js";
export * from "./runs.js";
export * from "./events.js";
export * from "./define.js";
export * from "./triggers/index.js";
export { statusLabel, priorityLabel, humanWords, type DescribeNames } from "./triggers/common.js";
export * from "./actions/index.js";
export * from "./config-depth.js";
export * from "./approvals.js";
