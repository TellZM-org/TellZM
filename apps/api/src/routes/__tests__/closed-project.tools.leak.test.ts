/** closed-project.leak.test.ts for the assistant: calls every tool that only reads (spec 086, FR-020 and SC-001). */
import { afterAll } from "vitest";
import { projectContentOfTool } from "../../lib/project-content.js";
import { teardownAuthzHarness } from "./authz-harness.js";
import { connectAssistant, TOOLS, type Assistant } from "./closed-project-app.js";
import { callsOfTool } from "./closed-project-examples.js";
import { proveNoLeaks, type Name, type Reasons } from "./closed-project-leaks.js";

const tools = TOOLS.filter((tool) => tool.requiredScope === null || tool.requiredScope.endsWith(".read"));

const reasons: Reasons = {
  bareIds: [
    ["get_form_process_template", "processTemplateId", "a stage keeps the process it starts"],
    ["get_form_process_instance", "processTemplateId", "a stage keeps the process it starts"],
  ],
  growing: [
    ["list_workspace_activity", "an audit list (contracts/access-rule.md)"],
    ["list_mcp_invocations", "an audit list: these calls themselves"],
  ],
  refused: [["get_gtd_item", "an entry of the caller's own list"]],
};

const assistants = {} as Record<Name, Assistant>;
afterAll(async () => {
  for (const assistant of Object.values(assistants)) await assistant.close();
  await teardownAuthzHarness();
});

proveNoLeaks({
  names: new Map(tools.map(({ name }) => [name, projectContentOfTool(name)?.[0] ?? "no"])),
  reasons,
  prepare: async (w) => {
    for (const name of ["olaf", "lena", "gina", "nils"] as const) assistants[name] = await connectAssistant(w[name], w.workspaceId, w.connections[name]);
  },
  callsFor: (w, person, name) => {
    const tool = tools.find((one) => one.name === name)!;
    const calls = [w.a, w.b, w.c].flatMap((things) => callsOfTool(tool, things, w, w[person]));
    return [...new Map(calls.map((args) => [JSON.stringify(args), args]))].map(([asked, args]) => ({
      asked,
      ask: async () => {
        const { ok, text } = await assistants[person].call(name, args);
        return { ok, body: text };
      },
    }));
  },
});
