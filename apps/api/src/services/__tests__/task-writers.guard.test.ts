/**
 * Spec 080, T037 (research R4): task rows are written in one place.
 *
 * Every task write outside `services/task.service.ts` must be on the allow-list below, with the
 * number of writes in that file and a reason. A write is `.task.create|createMany|update|updateMany|
 * upsert|delete|deleteMany(` on any client (`prisma`, `tx`, `t`, `writer`, ...), matched across line
 * breaks over the whole file. Raw SQL that writes the "Task" table is refused everywhere (no entry
 * can allow it). The test fails on a new write site, on a count that changed, and on an entry that
 * no longer writes anything, so the list cannot quietly grow or go stale.
 */
import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// This file sits in src/services/__tests__, so two levels up is src.
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const WRITE = /\.task\s*\.\s*(?:create|createMany|update|updateMany|upsert|delete|deleteMany)\s*\(/g;

/** Raw SQL that writes the Task table. Matched over the whole file, so it must be in a $executeRaw/$queryRaw string to matter; none is allowed. */
const RAW_TASK_WRITE = /(?:UPDATE\s+"Task"|INSERT\s+INTO\s+"Task"|DELETE\s+FROM\s+"Task")/g;

type AllowEntry = { file: string; sites: number; reason: string };

const ALLOWED: AllowEntry[] = [
  // Writes the R4 list names.
  { file: "cloud/demo/services/seed-workspace.ts", sites: 1, reason: "demo seed" },
  { file: "services/admin/user-archival.categories.ts", sites: 1, reason: "user archival reassigns a departing user's tasks" },
  { file: "services/soft-delete.service.ts", sites: 6, reason: "soft-delete cascade (and its restore); the single delete publishes task.deleted from the service" },
  { file: "services/recurring.service.ts", sites: 2, reason: "recurring flag" },
  { file: "services/process/guidance.service.ts", sites: 1, reason: "guidance text" },
  { file: "services/section.service.ts", sites: 2, reason: "section reparent moves the tasks of a section" },

  // Writes outside the R4 list. Ruled: no workflow event for these.
  { file: "workers/soft-delete-purge.worker.ts", sites: 1, reason: "purges rows already soft-deleted; no workflow event" },
  { file: "services/workspace-duplication/cloners/projects.cloner.ts", sites: 2, reason: "workspace duplication copies tasks into a new workspace; no workflow event" },

  // Dev scripts, and the old workflow executor (removed in T078).
  { file: "scripts/seed-authz-pair.ts", sites: 1, reason: "dev seed script (authorisation fixtures)" },
  { file: "scripts/verify-mcp-isolation.ts", sites: 2, reason: "dev verification script; creates and removes its own fixture tasks" },
  { file: "lib/workflow/action-executor.ts", sites: 8, reason: "the old workflow executor, still wired by the app; removed in T078" },
];

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (name === "__tests__" || name === "node_modules") continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith(".ts")) out.push(full);
  }
}

describe("task row writers (T037)", () => {
  it("only the allow-listed files write task rows outside task.service.ts, and the counts match", () => {
    const files: string[] = [];
    walk(SRC, files);

    const found = new Map<string, number>();
    const rawFound: string[] = [];
    for (const file of files) {
      const rel = path.relative(SRC, file).split(path.sep).join("/");
      const text = readFileSync(file, "utf8");
      if (RAW_TASK_WRITE.test(text)) rawFound.push(rel);
      RAW_TASK_WRITE.lastIndex = 0;
      if (rel === "services/task.service.ts") continue;
      const count = (text.match(WRITE) ?? []).length;
      if (count > 0) found.set(rel, count);
    }

    const problems: string[] = [];
    for (const rel of rawFound) problems.push(`${rel}: raw SQL writes the Task table; no allow-list entry can cover it`);
    for (const [rel, count] of found) {
      const entry = ALLOWED.find((e) => e.file === rel);
      if (!entry) problems.push(`${rel}: ${count} task write(s), not on the allow-list`);
      else if (entry.sites !== count) problems.push(`${rel}: ${count} task write(s), the allow-list says ${entry.sites}`);
    }
    for (const entry of ALLOWED) {
      if (!found.has(entry.file) && existsSync(path.join(SRC, entry.file))) {
        problems.push(`${entry.file}: on the allow-list but writes no task row any more`);
      }
    }

    expect(problems, `task row writes outside task.service.ts:\n${problems.join("\n")}`).toEqual([]);
  });
});
