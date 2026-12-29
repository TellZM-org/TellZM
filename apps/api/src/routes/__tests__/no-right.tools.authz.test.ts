/** no-right.authz.test.ts for the assistant (spec 088, net 4). */
import { vi } from "vitest";
import { projectContentOfTool } from "../../lib/project-content.js";
import { TOOLS } from "./closed-project-app.js";
import { TOOL_CALLS } from "./closed-project-examples.js";
import { NAMING_TOOLS, STAYING_TOOLS } from "./closed-project-names.js";
import { DOORS_OF_TOOLS } from "./no-right-doors.js";
import { proveDoors } from "./no-right-proof.js";

// Read once, when the file storage is loaded.
vi.hoisted(() => {
  process.env["LOCAL_UPLOAD_DIR"] = `/tmp/tellzm-no-right-tools-${process.pid}`;
});

const contentOf = (tool: string) => projectContentOfTool(tool)?.[0] ?? "no";

/** By its scope, or because reading and writing is an argument of it. */
function writes({ requiredScope, inputSchema }: (typeof TOOLS)[number]): boolean {
  const { action } = (inputSchema as { properties?: Record<string, { enum?: unknown[] }> }).properties ?? {};
  return (requiredScope?.endsWith(".write") ?? false) || (action?.enum?.includes("create") ?? false);
}

proveDoors({
  doors: TOOLS.filter((tool) => writes(tool) && contentOf(tool.name) !== "no").map(({ name }) => name),
  lines: DOORS_OF_TOOLS,
  hasExample: (tool) => ["open", "task", "page"].includes(contentOf(tool)) || tool in TOOL_CALLS || tool in NAMING_TOOLS || tool in STAYING_TOOLS || tool === "manage_record_links",
});
