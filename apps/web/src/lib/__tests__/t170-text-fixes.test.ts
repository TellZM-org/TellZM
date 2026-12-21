// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { metadata as docsLayoutMetadata } from "../../../app/docs/layout";
import { metadata as docsIndexMetadata } from "../../../app/docs/page";

function resolveDocsIndexTitle(): string {
  const layoutTitle = docsLayoutMetadata.title;
  const pageTitle = docsIndexMetadata.title;

  if (pageTitle && typeof pageTitle === "object" && "absolute" in pageTitle && pageTitle.absolute) {
    return pageTitle.absolute;
  }

  const template =
    layoutTitle && typeof layoutTitle === "object" && "template" in layoutTitle && layoutTitle.template
      ? layoutTitle.template
      : "%s";

  if (typeof pageTitle === "string") {
    return template.replace("%s", pageTitle);
  }
  if (layoutTitle && typeof layoutTitle === "object" && "default" in layoutTitle && layoutTitle.default) {
    // Next.js applies the root layout's "%s · TellZM" template to a child layout's default title.
    return `${layoutTitle.default} · TellZM`;
  }
  return "";
}

describe("T170 text fixes — /docs index tab title & /oauth/authorize copy", () => {
  it("resolves /docs index title with the word 'docs' at most once (not 'Docs — TellZM docs')", () => {
    const resolved = resolveDocsIndexTitle();
    expect(resolved).toBeTruthy();
    const matches = resolved.match(/\bdocs\b/gi) ?? [];
    expect(matches).toHaveLength(1);
  });

  it("keeps the child doc page title template in docs/layout.tsx", () => {
    const layoutTitle = docsLayoutMetadata.title;
    expect(layoutTitle).toMatchObject({
      template: "%s — TellZM docs",
    });
  });

  it("oauth/authorize page no longer says 'in one of your workspaces' above the multi-select picker", () => {
    const oauthPagePath = path.resolve(
      __dirname,
      "../../../app/oauth/authorize/page.tsx",
    );
    const source = readFileSync(oauthPagePath, "utf8");
    expect(source).not.toContain("in one of your workspaces");
    expect(source).toMatch(/act on your behalf in your selected workspaces/i);
  });
});
