// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { Product } from "../../edition-types/product";

const edition = vi.hoisted(() => ({ product: {} as Product }));
vi.mock("@edition/product", () => edition);
vi.mock("@edition/runtime-site", async () => import("../runtime-site"));

import { AboutDialog } from "../../components/layout/AboutDialog";
import { SourceCodeLink } from "../../components/layout/SourceCodeLink";

// Not a plain import: in a package without the cloud this is the very module that is mocked.
const { product: community } = await vi.importActual<typeof import("../product")>("../product");

afterEach(() => {
  cleanup();
  delete window.__TELLZM_RUNTIME__;
});

const href = (name: RegExp) => screen.getByRole("link", { name }).getAttribute("href");

describe("version and source code", () => {
  it("shows the version that runs and links to its source", () => {
    const sourceUrl = "https://example.test/tree/v1.2.3";
    window.__TELLZM_RUNTIME__ = { drawioOrigin: null, publicUrl: null, mcpUrl: null, mailAvailable: false, version: "1.2.3", sourceUrl };
    render(<AboutDialog open onOpenChange={() => undefined} />);
    expect(screen.getByText("1.2.3")).toBeTruthy();
    expect(screen.getByText(/AGPL-3\.0/)).toBeTruthy();
    expect(href(/source code of this version/)).toBe(sourceUrl);
  });

  it("a build without a version says so and links to the project", () => {
    render(<AboutDialog open onOpenChange={() => undefined} />);
    expect(screen.getByText("development version")).toBeTruthy();
    expect(href(/source code of this version/)).toBe("https://github.com/TellZM-org/tellzm");
  });

  it("signed-out pages offer the source where the licence asks for it", () => {
    edition.product = community;
    render(<SourceCodeLink />);
    expect(href(/Source code/)).toBe("https://github.com/TellZM-org/tellzm");
    cleanup();
    edition.product = { ...community, offersSource: false };
    expect(render(<SourceCodeLink />).container.innerHTML).toBe("");
  });
});
