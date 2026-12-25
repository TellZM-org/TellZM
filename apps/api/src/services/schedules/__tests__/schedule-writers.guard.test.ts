/**
 * Repeating jobs are written in one place, lib/schedules.ts. BullMQ 6 ignores a `repeat` option in
 * a job's options without an error and runs the job once, so a stray one loses its schedule.
 * A second upsertJobScheduler elsewhere would add a schedule that the list does not know about.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const API = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const SCHEDULE_FILE = path.join(API, "src/lib/schedules.ts");
// The public copy has no scripts folder.
const SCAN_ROOTS = [path.join(API, "src"), path.join(API, "scripts")].filter((root) => existsSync(root));

const UPSERT_CALL = /\bupsertJobScheduler\(/;
const REPEAT_OPTION = /\brepeat\s*:\s*\{/;

/**
 * The faults in one file's source text. `mayUpsert` is true only for lib/schedules.ts.
 * It takes the text, not a path, so the samples below can exercise it directly.
 */
function scheduleFaults(source: string, mayUpsert: boolean): string[] {
  const faults: string[] = [];
  if (!mayUpsert && UPSERT_CALL.test(source)) faults.push("upsertJobScheduler(");
  if (REPEAT_OPTION.test(source)) faults.push("repeat: {");
  return faults;
}

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "__tests__") files.push(...sourceFiles(full));
    } else if (entry.name.endsWith(".ts")) {
      files.push(full);
    }
  }
  return files;
}

describe("scheduleFaults", () => {
  it("catches a call to upsertJobScheduler outside the list", () => {
    expect(scheduleFaults(`await queue.upsertJobScheduler("tick", { every: 60_000 });`, false)).toEqual([
      "upsertJobScheduler(",
    ]);
  });

  it("catches repeat as a job option", () => {
    expect(scheduleFaults(`await queue.add("tick", {}, { repeat: { every: 60_000 } });`, false)).toEqual([
      "repeat: {",
    ]);
  });

  it("catches repeat as a job option across lines", () => {
    const source = `queue.add("x", {}, {\n  jobId: "x",\n  repeat:\n    { every: 1 },\n});`;
    expect(scheduleFaults(source, true)).toEqual(["repeat: {"]);
  });

  it("allows upsertJobScheduler in lib/schedules.ts", () => {
    expect(scheduleFaults(`await queue.upsertJobScheduler("tick", { every: 1 });`, true)).toEqual([]);
  });

  it("lets innocent text pass", () => {
    for (const source of [
      `const copies = "ab".repeat(3);`,
      `const repeatCount = { max: 3 };`,
      `const policy = { repeat: "daily" };`,
      `const job = { repeats: 2 };`,
      `// upsertJobScheduler keeps one entry per key.`,
    ]) {
      expect(scheduleFaults(source, false)).toEqual([]);
    }
  });
});

describe("repeating jobs are written only in lib/schedules.ts", () => {
  it("no file outside it calls upsertJobScheduler or passes repeat as a job option", () => {
    const files = SCAN_ROOTS.flatMap((root) => sourceFiles(root));
    expect(files.length).toBeGreaterThan(100);

    const offenders = files.flatMap((file) => {
      const faults = scheduleFaults(readFileSync(file, "utf8"), file === SCHEDULE_FILE);
      return faults.length > 0 ? [`${path.relative(API, file)}: ${faults.join(", ")}`] : [];
    });
    expect(offenders).toEqual([]);
  });
});
