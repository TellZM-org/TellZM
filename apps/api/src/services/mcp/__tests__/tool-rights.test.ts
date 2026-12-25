/** Every assistant tool on forms, processes, reports and routines asks for the right its route asks for. */
import { describe, expect, it } from "vitest";
import { getFormTools } from "../tools/form.tools.js";
import { getFormProcessTools } from "../tools/form-process.tools.js";
import { getReportsTools } from "../tools/reports.tools.js";
import { getRoutinesTools } from "../tools/routines.tools.js";
import { getWorkspaceTools } from "../tools/workspace.tools.js";
import { CHECKED_BY_SERVICE, TOOL_RIGHTS } from "../tool-rights.js";
import { collectDomainToolDefinitions, stubToolContext } from "../tool-registry.js";
import { PROJECT_CONTENT_OF_TOOLS, projectContentOfTool } from "../../../lib/project-content.js";

describe("rights of the assistant's tools", () => {
  const tools = [...getFormTools(), ...getFormProcessTools(), ...getReportsTools(), ...getRoutinesTools()];

  it("names a right for every tool, or the service that checks it", () => {
    const unnamed = tools.map((t) => t.name).filter((n) => !TOOL_RIGHTS.has(n) && !CHECKED_BY_SERVICE.has(n));
    expect(unnamed).toEqual([]);
  });

  it("names no tool that does not exist", () => {
    const names = new Set([...tools, ...getWorkspaceTools()].map((t) => t.name));
    expect([...TOOL_RIGHTS.keys(), ...CHECKED_BY_SERVICE].filter((n) => !names.has(n))).toEqual([]);
  });

  it("a tool that writes never gets by with a right to read", () => {
    const weak = tools
      .filter((t) => t.requiredScope?.endsWith(".write"))
      .filter((t) => TOOL_RIGHTS.get(t.name)?.capability.startsWith("view_"))
      .map((t) => t.name);
    expect(weak).toEqual([]);
  });
});

describe("what the assistant's tools do with projects (lib/project-content.ts, spec 086)", () => {
  const names = collectDomainToolDefinitions(stubToolContext()).map((t) => t.name);

  it("every tool has a line", () => {
    expect(names.filter((n) => !projectContentOfTool(n))).toEqual([]);
  });

  it("every line counts for at least one tool", () => {
    const used = new Set(names.map(projectContentOfTool));
    expect(PROJECT_CONTENT_OF_TOOLS.filter((line) => !used.has(line)).map(([, pattern]) => pattern)).toEqual([]);
  });
});
