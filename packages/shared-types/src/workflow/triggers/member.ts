import { defineTrigger } from "../define.js";
import { NoConfigSchema, surface } from "./common.js";

// The member-joined trigger (contracts/catalogue.md "Other triggers"). Item: member.
// No settings. Values are under `member.*`.

export const memberJoined = defineTrigger({
  type: "member.joined",
  label: "Member joined",
  category: "member",
  itemKind: "member",
  configSchema: NoConfigSchema,
  configFields: [],
  ...surface([{ path: "member.*", label: "Member value", kind: "text" }]),
  matches: () => true,
  describe: () => "When someone joins the workspace",
  firesFrom: ["invite accept", "member add"],
});
