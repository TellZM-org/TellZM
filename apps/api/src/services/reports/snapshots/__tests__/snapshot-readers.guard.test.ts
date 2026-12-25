import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Saved figures leave the API only through visibleTiles (spec 084, FR-002). Another file that reads the table would be
// a way around that rule.

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const ALLOWED = [
  "services/reports/snapshots/read.service.ts",
  "services/reports/snapshots/save.service.ts",
  "services/reports/snapshots/retention.service.ts",
  // Only for owners and admins, who see every project.
  "services/account/data-export.service.ts",
];

function readsSavedTiles(source: string): boolean {
  if (/\breportSnapshotTile\b/.test(source)) return true;
  if (/ReportSnapshotTile"/.test(source)) return true;
  return /\breportSnapshot\b/.test(source) && /\btiles\s*:/.test(source);
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sources(full);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [full] : [];
  });
}

describe("readers of saved figures", () => {
  it("are only the known files", () => {
    const found = sources(SRC).filter((file) => readsSavedTiles(readFileSync(file, "utf8"))).map((file) => path.relative(SRC, file));
    expect(found.filter((file) => !ALLOWED.includes(file))).toEqual([]);
    expect(found).toContain("services/reports/snapshots/read.service.ts");
  });

  it("are recognised in each form", () => {
    expect(readsSavedTiles("db.reportSnapshotTile.findMany()")).toBe(true);
    expect(readsSavedTiles("db.reportSnapshot.findFirst({ include: { tiles: true } })")).toBe(true);
    expect(readsSavedTiles('db.$queryRaw`SELECT * FROM "ReportSnapshotTile"`')).toBe(true);
    expect(readsSavedTiles("db.reportSnapshot.count()")).toBe(false);
  });
});
