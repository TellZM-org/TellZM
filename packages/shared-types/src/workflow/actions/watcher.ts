import { z } from "zod";
import { configField, defineAction } from "../define.js";
import { RecipientsSchema, recipientWords } from "./common.js";

// Task watchers (contracts/catalogue.md "Task watchers", research R17 D1). The owner
// decided on 2026-12-17 to build minimal watchers in 080. Users who are not workspace
// members are skipped at run time, not refused here.

export const taskAddWatcher = defineAction({
  type: "task.add_watcher",
  label: "Add followers",
  category: "task",
  configSchema: z.object({ users: RecipientsSchema }),
  configFields: [configField("users", "Followers", "members", true)],
  outsideEffect: false,
  describe: (config) => `Add ${recipientWords(config.users)} to the followers of the task`,
});
