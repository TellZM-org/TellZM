/** Every assistant tool says which right it needs, or who asks and why none. */
import { describe, expect, it } from "vitest";
import { TOOL_RIGHTS } from "../tool-rights.js";
import { collectDomainToolDefinitions, metaToolDefinitions, stubToolContext } from "../tool-registry.js";
import { PROJECT_CONTENT_OF_TOOLS, projectContentOfTool } from "../../../lib/project-content.js";

const domain = collectDomainToolDefinitions(stubToolContext());
const all = [...metaToolDefinitions(), ...domain];

/** Tools that change something and need no right. Whoever adds one here says in its entry why. */
const WRITES_WITHOUT_RIGHT = [
  "assign_to_bucket", "create_gtd_item", "delete_gtd_item", "export_page", "mark_notification_read", "publish_page", "toggle_gtd_checklist", "update_gtd_item",
];

describe("rights of the assistant's tools", () => {
  const ruleOf = (name: string) => TOOL_RIGHTS.get(name);

  it("every tool has an entry", () => {
    expect(all.map((t) => t.name).filter((name) => !ruleOf(name))).toEqual([]);
  });

  it("no entry without a tool", () => {
    const names = new Set(all.map((t) => t.name));
    expect([...TOOL_RIGHTS.keys()].filter((name) => !names.has(name))).toEqual([]);
  });

  it("a tool that writes never gets by with a right to read", () => {
    const weak = all.filter((t) => {
      const rule = ruleOf(t.name);
      return t.requiredScope?.endsWith(".write") && rule && "capability" in rule && rule.capability.startsWith("view_");
    });
    expect(weak.map((t) => t.name)).toEqual([]);
  });

  it("a tool that writes and needs no right stands on the short list", () => {
    const free = domain.filter((t) => {
      const rule = ruleOf(t.name);
      return !t.requiredScope?.endsWith(".read") && t.requiredScope !== null && rule && "none" in rule;
    });
    expect(free.map((t) => t.name).sort()).toEqual(WRITES_WITHOUT_RIGHT);
  });

  it("every entry without a right says why", () => {
    const silent = [...TOOL_RIGHTS].filter(([, rule]) => ("none" in rule ? rule.none : "askedBy" in rule ? rule.askedBy : "x").trim() === "");
    expect(silent.map(([name]) => name)).toEqual([]);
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
