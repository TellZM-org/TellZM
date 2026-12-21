// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ALL_DOC_PAGES, DOC_SECTIONS } from "../../../content/docs/manifest";
import { docsHelpSection } from "../../edition/docs-help";
import { docsTexts } from "../../edition/docs-texts";

// The pages of a self-hosted installation, also when the cloud's folder is there.
vi.mock("@edition/docs-texts", async () => await import("../../edition/docs-texts"));
vi.mock("@edition/docs-help", async () => await import("../../edition/docs-help"));
vi.mock("@edition/runtime-site", async () => await import("../../edition/runtime-site"));
vi.mock("next/cache", () => ({ unstable_noStore: vi.fn() }));
const { fillDocsText, readDocsPage } = await import("../docs-text");

beforeEach(() => void vi.stubEnv("APP_URL", "https://team.example.test"));
afterEach(() => void vi.unstubAllEnvs());

describe("the help pages of a self-hosted installation (spec 081 T111)", () => {
  it("name its own addresses, read at each request", async () => {
    expect(docsTexts()).toMatchObject({
      appHost: "team.example.test",
      apiUrl: "https://team.example.test",
      mcpUrl: "https://team.example.test/mcp",
      mcpEndpoint: "https://team.example.test/mcp",
      mcpMetadataUrl: "https://team.example.test/.well-known/oauth-protected-resource",
    });
    vi.stubEnv("APP_URL", "http://localhost:8080/");
    vi.stubEnv("MCP_PUBLIC_ORIGIN", "https://mcp.example.test");
    expect(docsTexts()).toMatchObject({ appUrl: "http://localhost:8080", mcpHost: "mcp.example.test" });
    const { unstable_noStore } = await import("next/cache");
    expect(unstable_noStore).toHaveBeenCalled();
  });

  it("have no placeholder left, no address of the cloud, and nothing to buy", async () => {
    expect(DOC_SECTIONS[0]).toBe(docsHelpSection);
    const helpPages = ALL_DOC_PAGES.filter((p) => p.slug.startsWith("help/"));
    const allPages = ALL_DOC_PAGES;
    const texts = [
      ...DOC_SECTIONS.map((s) => fillDocsText(`${s.title} ${s.description}`)),
      ...allPages.map((p) => `${p.title} ${p.summary}`),
      ...(await Promise.all(allPages.map(readDocsPage))),
    ];
    const helpTexts = [
      ...helpPages.map((p) => `${p.title} ${p.summary}`),
      ...(await Promise.all(helpPages.map(readDocsPage))),
    ];
    for (const text of texts) {
      expect(text).not.toMatch(/\{\{docs/);
      expect(text).not.toMatch(/tellzm\.com/i);
    }
    for (const text of helpTexts) {
      expect(text).not.toMatch(/\b(pricing|billing|billable|stripe|trial|upgrade|your plan|company plan|contact sales)\b/i);
    }
  });

  it("refuse a placeholder that does not exist", () => {
    expect(() => fillDocsText("{{docs.nothing}}")).toThrow(/nothing/);
    expect(fillDocsText("{{ $json.id }}")).toBe("{{ $json.id }}");
  });

  it("link only to pages that exist", async () => {
    const slugs = ALL_DOC_PAGES.map((p) => p.slug);
    for (const page of ALL_DOC_PAGES) {
      const text = await readDocsPage(page);
      for (const [, target] of text.matchAll(/\]\((\/[^)#]*)/g)) {
        expect(target, page.slug).toMatch(/^\/docs/);
        expect([...slugs, ""], page.slug).toContain(target!.replace(/^\/docs\/?/, ""));
      }
    }
  });

  it("the files of the manifest are part of the public copy", () => {
    for (const page of ALL_DOC_PAGES) {
      expect(page.file).toMatch(/^content\/docs\//);
      expect(existsSync(path.join(process.cwd(), page.file)), page.file).toBe(true);
      expect(readFileSync(path.join(process.cwd(), page.file), "utf8")).toMatch(/^# /);
    }
  });
});
