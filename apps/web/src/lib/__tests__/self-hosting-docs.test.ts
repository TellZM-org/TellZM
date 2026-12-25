// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { DocsTexts } from "../../edition-types/docs";

/** Must match apps/api/src/cli/run.ts COMMANDS keys. */
const CLI_COMMANDS = new Set(["migrate", "owner-recover", "schedules", "setup-code", "version"]);

const WEB_ROOT = path.resolve(__dirname, "../../..");
const REPO_ROOT = path.resolve(WEB_ROOT, "../..");

const SELF_HOSTING_DIR = path.join(WEB_ROOT, "content/docs/self-hosting");
const SELF_HOSTING_PAGES = [
  "install.md",
  "settings.md",
  "email.md",
  "accounts.md",
  "backup.md",
  "upgrade.md",
  "ai-assistants.md",
  "build-from-source.md",
] as const;

/** Published release unpacks overlay files at the repository root; development keeps them under oss/overlay. */
function overlayPath(name: string): string {
  const atRoot = path.join(REPO_ROOT, name);
  if (existsSync(atRoot)) return atRoot;
  const underOverlay = path.join(REPO_ROOT, "oss/overlay", name);
  expect(existsSync(underOverlay), `missing overlay file ${name}`).toBe(true);
  return underOverlay;
}

function readPage(name: (typeof SELF_HOSTING_PAGES)[number]): string {
  return readFileSync(path.join(SELF_HOSTING_DIR, name), "utf8");
}

function envExampleKeys(): Set<string> {
  const text = readFileSync(overlayPath(".env.example"), "utf8");
  const keys = new Set<string>();
  for (const line of text.split("\n")) {
    const match = /^(?:#\s*)?([A-Z][A-Z0-9_]*)=/.exec(line);
    if (match) keys.add(match[1]!);
  }
  return keys;
}

function settingsDocKeys(): Set<string> {
  const text = readPage("settings.md");
  const keys = new Set<string>();
  for (const match of text.matchAll(/\| `([A-Z][A-Z0-9_]*)` \|/g)) {
    keys.add(match[1]!);
  }
  return keys;
}

const OVERLAY_SCRIPTS = ["setup.sh", "backup.sh", "restore.sh"] as const;
const OVERLAY_FILES_IN_COMMANDS = [
  "compose.yaml",
  ".env.example",
  "Caddyfile",
  ...OVERLAY_SCRIPTS,
] as const;

describe("T110 — self-hosting docs stay aligned with oss/overlay and the CLI", () => {
  it("settings.md lists exactly the keys in .env.example (both directions)", () => {
    const fromExample = envExampleKeys();
    const fromDoc = settingsDocKeys();
    expect(fromDoc).toEqual(fromExample);
  });

  it("every tellzm subcommand named in the self-hosting pages exists", () => {
    const used = new Set<string>();
    for (const page of SELF_HOSTING_PAGES) {
      const text = readPage(page);
      for (const match of text.matchAll(/\btellzm ([a-z][a-z0-9-]*)/g)) {
        used.add(match[1]!);
      }
    }
    for (const name of used) {
      expect(CLI_COMMANDS.has(name), `unknown tellzm command: ${name}`).toBe(true);
    }
  });

  it("every ./script.sh named in the pages exists in the overlay", () => {
    for (const script of OVERLAY_SCRIPTS) {
      expect(existsSync(overlayPath(script)), script).toBe(true);
    }
    for (const page of SELF_HOSTING_PAGES) {
      const text = readPage(page);
      for (const match of text.matchAll(/\.\/(setup|backup|restore)\.sh/g)) {
        const file = `${match[1]}.sh`;
        expect(existsSync(overlayPath(file)), `${page} references ./${file}`).toBe(true);
      }
    }
  });

  it("core overlay files referenced in install.md exist", () => {
    const install = readPage("install.md");
    for (const file of OVERLAY_FILES_IN_COMMANDS) {
      if (file.endsWith(".sh")) continue;
      expect(install.includes(file), `install.md should mention ${file}`).toBe(true);
      expect(existsSync(overlayPath(file)), file).toBe(true);
    }
  });

  it("the pages name no address of the site that shows them: tellzm.com shows them too", () => {
    for (const page of SELF_HOSTING_PAGES) expect(readPage(page), page).not.toContain("{{docs.");
  });
});
