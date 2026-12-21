/**
 * Start program of a self-hosted installation (spec 081 T073). index.ts and what it imports open
 * connections while they load, so the settings are checked here, before it is loaded. The cloud
 * starts index.ts directly.
 */
import { checkSettings } from "./lib/env-check.js";

const { problems, notices } = checkSettings(process.env);
for (const notice of notices) console.warn(notice);

if (problems.length > 0) {
  console.error("TellZM cannot start. Correct these settings and start again:");
  for (const { setting, text } of problems) console.error(`  ${setting}: ${text}`);
  process.exit(1);
}

await import("./index.js");
