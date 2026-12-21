/**
 * Spec 081, T079: an installation without internet must work, so a page may not fetch anything
 * from another host by itself. Every https:// host in the web's code is on the list below with a
 * reason; a new one fails the test, and so does an entry that is no longer needed. The cloud's own
 * folders, comments and tests are not checked.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const CAPTCHA = "only when an administrator set a captcha for public forms";
const PLACEHOLDER = "example text in an empty field";
const LINK = "a link that a person clicks";

const ALLOWED: Record<string, { hosts: string[]; reason: string }> = {
  "app/(app)/[workspaceSlug]/settings/assistants/page.tsx": { hosts: ["claude.ai"], reason: LINK },
  "app/(app)/[workspaceSlug]/settings/uploads/page.tsx": {
    hosts: ["cdn.example.com", "r2.cloudflarestorage.com", "s3.us-east-1.amazonaws.com"],
    reason: PLACEHOLDER,
  },
  "app/(app)/profile/page.tsx": { hosts: ["example.com"], reason: PLACEHOLDER },
  "app/docs/_components/DocsTopBar.tsx": { hosts: ["www.npmjs.com"], reason: LINK },
  "src/components/base/CaptchaWidget.tsx": {
    hosts: ["challenges.cloudflare.com", "js.hcaptcha.com", "www.google.com"],
    reason: CAPTCHA,
  },
  "src/components/integrations/ConnectIntegrationModal.tsx": { hosts: ["api.example.com"], reason: PLACEHOLDER },
  "src/components/integrations/WebhookEndpointPanel.tsx": { hosts: ["example.com"], reason: PLACEHOLDER },
  "src/components/pages/doc/FormatToolbar.tsx": { hosts: ["example.com"], reason: PLACEHOLDER },
  "src/lib/csp.ts": { hosts: ["challenges.cloudflare.com", "js.hcaptcha.com"], reason: CAPTCHA },
  "src/lib/runtime-config.ts": { hosts: ["github.com"], reason: LINK },
};

function outsideHosts(text: string): string[] {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  const hosts = [...code.matchAll(/https?:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi)].map((match) => match[1]!.toLowerCase());
  return [...new Set(hosts)].sort();
}

function sourceFiles(folder: string): string[] {
  return readdirSync(path.join(WEB, folder), { withFileTypes: true }).flatMap((entry) => {
    const file = `${folder}/${entry.name}`;
    if (entry.isDirectory()) return ["__tests__", "cloud", "(cloud)"].includes(entry.name) ? [] : sourceFiles(file);
    return /\.tsx?$/.test(entry.name) ? [file] : [];
  });
}

describe("no other host in the web's code", () => {
  it("every host is on the list, and the list has nothing more", () => {
    const found = Object.fromEntries(
      [...sourceFiles("src"), ...sourceFiles("app")]
        .map((file) => [file, outsideHosts(readFileSync(path.join(WEB, file), "utf8"))] as const)
        .filter(([, hosts]) => hosts.length > 0),
    );
    expect(found).toEqual(Object.fromEntries(Object.entries(ALLOWED).map(([file, entry]) => [file, entry.hosts])));
  });

  it("the check sees a host in code and skips comments, localhost and placeholders", () => {
    expect(outsideHosts('load("https://cdn.Example.net/a.js"); // https://not.this\n/* https://nor.this */ "http://localhost:1" "https://..."')).toEqual([
      "cdn.example.net",
    ]);
  });
});
