import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { workflowV2 } from "@axon/shared-types";

// The catalogue must match the contract. The trigger tables and the action tables of
// specs/080-workflows-that-work/contracts/catalogue.md list every type key in
// their first column. This test reads them and compares them with the registries.
// The flow-steps table (branch, wait) is a table of step kinds, so it is not read here.

const here = dirname(fileURLToPath(import.meta.url));
// here = apps/api/src/lib/workflow/__tests__/catalogue; seven levels up is the repository root.
const repoRoot = resolve(here, "../../../../../../..");
const contractPath = resolve(repoRoot, "specs/080-workflows-that-work/contracts/catalogue.md");

/** The backticked type keys in the first column of the rows between "## Triggers" and the operators section. */
function triggerKeysIn(markdown: string): string[] {
  const start = markdown.indexOf("\n## Triggers\n");
  const end = markdown.indexOf("\n## Condition operators by field kind");
  if (start === -1 || end === -1 || end < start) {
    throw new Error("catalogue.md: the Triggers section was not found");
  }
  const keys: string[] = [];
  for (const line of markdown.slice(start, end).split("\n")) {
    const match = /^\| `([^`]+)` \|/.exec(line);
    if (match?.[1] !== undefined) keys.push(match[1]);
  }
  return keys;
}

/** The index of the next heading (a line starting "## " or "**") at or after `from`; the file's end when there is none. */
function nextHeading(markdown: string, from: number): number {
  const found = ["\n## ", "\n**"].map((marker) => markdown.indexOf(marker, from)).filter((index) => index !== -1);
  return found.length === 0 ? markdown.length : Math.min(...found);
}

/** The backticked type keys in the rows of one table, from `startMarker` up to `endMarker` (or the end of the file). */
function keysBetween(markdown: string, startMarker: string, endMarker: string | null): string[] {
  const start = markdown.indexOf(startMarker);
  if (start === -1) throw new Error(`catalogue.md: the section "${startMarker.trim()}" was not found`);
  const end =
    endMarker === null ? nextHeading(markdown, start + startMarker.length) : markdown.indexOf(endMarker, start + startMarker.length);
  if (end === -1) throw new Error(`catalogue.md: the section after "${startMarker.trim()}" was not found`);
  const keys: string[] = [];
  for (const line of markdown.slice(start, end).split("\n")) {
    const match = /^\| `([^`]+)` \|/.exec(line);
    if (match?.[1] !== undefined) keys.push(match[1]);
  }
  return keys;
}

/** The action keys: the task-action and other-action tables, and the task-watcher table. Not the flow steps. */
function actionKeysIn(markdown: string): string[] {
  return [
    ...keysBetween(markdown, "\n**Task actions.**", "\n**Other actions.**"),
    ...keysBetween(markdown, "\n**Other actions.**", "\n**Flow steps.**"),
    ...keysBetween(markdown, "\n**Task watchers", null),
  ];
}

const hasContract = existsSync(contractPath);

describe.skipIf(!hasContract)("the action catalogue against contracts/catalogue.md", () => {
  function loadDocumented(): string[] {
    const contract = readFileSync(contractPath, "utf8");
    return actionKeysIn(contract);
  }

  it("reads the action tables of the contract", () => {
    expect(loadDocumented()).toHaveLength(27);
  });

  it("lists every documented action exactly once", () => {
    const documented = loadDocumented();
    expect(new Set(documented).size).toBe(documented.length);
  });

  it("has a definition for exactly the documented actions", () => {
    const documented = loadDocumented();
    expect(Object.keys(workflowV2.ACTIONS).sort()).toEqual([...documented].sort());
  });

  it("uses the same keys as ACTION_TYPES", () => {
    const documented = loadDocumented();
    expect([...workflowV2.ACTION_TYPES].sort()).toEqual([...documented].sort());
  });

  it("does not read the flow steps as actions", () => {
    const documented = loadDocumented();
    expect(documented).not.toContain("branch");
    expect(documented).not.toContain("wait");
  });
});

describe.skipIf(!hasContract)("the trigger catalogue against contracts/catalogue.md", () => {
  function loadDocumented(): string[] {
    const contract = readFileSync(contractPath, "utf8");
    return triggerKeysIn(contract);
  }

  it("reads the trigger tables of the contract", () => {
    expect(loadDocumented()).toHaveLength(32);
  });

  it("lists every documented type exactly once", () => {
    const documented = loadDocumented();
    expect(new Set(documented).size).toBe(documented.length);
  });

  it("has a definition for exactly the documented types", () => {
    const documented = loadDocumented();
    expect(Object.keys(workflowV2.TRIGGERS).sort()).toEqual([...documented].sort());
  });

  it("uses the same keys as TRIGGER_TYPES", () => {
    const documented = loadDocumented();
    expect([...workflowV2.TRIGGER_TYPES].sort()).toEqual([...documented].sort());
  });
});
