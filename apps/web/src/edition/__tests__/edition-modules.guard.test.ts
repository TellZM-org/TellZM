import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const webRoot = join(__dirname, "../..");
const communityDir = join(webRoot, "edition");
const cloudDir = join(webRoot, "cloud", "edition");
const cloudPresent = existsSync(cloudDir);

function listModuleFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const entries = readdirSync(dir, { withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && (e.name.endsWith(".ts") || e.name.endsWith(".tsx")))
    .map((e) => e.name)
    .sort();
}

describe("edition module parity (spec 081 T024)", () => {
  const communityFiles = listModuleFiles(communityDir);
  const cloudFiles = cloudPresent ? listModuleFiles(cloudDir) : [];

  it("lists community edition modules", () => {
    expect(communityFiles.length).toBeGreaterThan(0);
  });

  it("every community module has a cloud counterpart when cloud is present", () => {
    if (!cloudPresent) return;
    for (const file of communityFiles) {
      const cloudPath = join(cloudDir, file);
      expect(existsSync(cloudPath), `missing cloud edition module for ${file}`).toBe(true);
    }
  });

  it("every cloud module has a community counterpart", () => {
    const runReverse = cloudPresent;
    if (!runReverse) return;
    for (const file of cloudFiles) {
      const communityPath = join(communityDir, file);
      expect(existsSync(communityPath), `missing community edition module for ${file}`).toBe(
        true,
      );
    }
  });

  it("cloud edition folder is a directory when present", () => {
    if (!cloudPresent) return;
    expect(statSync(cloudDir).isDirectory()).toBe(true);
  });

  it("keeps the provider of the root layout a server module", () => {
    for (const dir of cloudPresent ? [communityDir, cloudDir] : [communityDir]) {
      const source = readFileSync(join(dir, "auth-provider.tsx"), "utf8");
      expect(source, dir).not.toMatch(/^\s*["']use client["']/m);
    }
    const layout = readFileSync(join(webRoot, "../app/layout.tsx"), "utf8");
    expect(layout).toContain('from "@edition/auth-provider"');
  });
});
