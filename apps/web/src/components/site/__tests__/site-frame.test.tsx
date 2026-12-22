// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HAS_CLOUD_TREE } from "../../../__tests__/edition-presence";

const state = vi.hoisted(() => ({ pathname: "/docs", signedIn: false, loaded: true }));
vi.mock("next/navigation", () => ({ usePathname: () => state.pathname }));
vi.mock("@edition/auth", () => ({ useAuth: () => ({ isLoaded: state.loaded, isSignedIn: state.signedIn }) }));

import { siteNavigation } from "@edition/site-navigation";
import { siteNavigation as communityNavigation } from "../../../edition/site-navigation";
import { DOC_SECTIONS, findDocPage } from "../../../../content/docs/manifest";
import { SiteShell } from "../SiteShell";
import { currentState } from "../SiteHeader";
import { footerGroups } from "../SiteFooter";

const APP = join(__dirname, "../../../../app");

beforeEach(() => Object.assign(state, { pathname: "/docs", signedIn: false, loaded: true }));
afterEach(cleanup);

/** Has this address a page file, in the cloud's folder or beside it? */
function hasPage(href: string): boolean {
  if (href.startsWith("/docs/")) return findDocPage(href.slice("/docs/".length)) !== undefined;
  const path = href.replace(/^\/blog\/(en|ar)$/, "/blog/[lang]");
  return ["", "(cloud)"].some((group) =>
    ["", "[[...sign-in]]", "[[...sign-up]]"].some((rest) => existsSync(join(APP, group, path, rest, "page.tsx"))),
  );
}

describe("header and footer of the public pages", () => {
  it("lead only to pages that exist", () => {
    for (const locale of ["en", "ar"] as const) {
      const nav = siteNavigation[locale];
      const links = [...nav.header, nav.signIn, ...(nav.signUp ? [nav.signUp] : []), ...footerGroups(locale).flatMap((g) => g.links)];
      for (const link of links) expect(hasPage(link.href), link.href).toBe(true);
    }
  });

  it("list every section of the docs in the footer", () => {
    render(<SiteShell>x</SiteShell>);
    const footer = within(screen.getByRole("contentinfo"));
    for (const section of DOC_SECTIONS) {
      expect(footer.getByRole("link", { name: section.title })).toHaveAttribute("href", `/docs/${section.pages[0]!.slug}`);
    }
  });

  it("mark where the visitor is, on a page and below it, and not on a namesake", () => {
    expect(currentState("/docs", "/docs")).toBe("page");
    expect(currentState("/docs/mcp", "/docs")).toBe("true");
    expect(currentState("/docs-old", "/docs")).toBeUndefined();
    expect(currentState(null, "/docs")).toBeUndefined();

    state.pathname = "/docs/mcp";
    render(<SiteShell>x</SiteShell>);
    const header = within(screen.getByRole("banner"));
    expect(header.getByRole("link", { name: "Docs" })).toHaveAttribute("aria-current", "true");
    expect(header.getAllByRole("link").filter((link) => link.hasAttribute("aria-current"))).toHaveLength(1);
  });

  it("keep the header outside <main>, where it can stay at the top, and offer a way past it", () => {
    render(<SiteShell className="overflow-x-hidden">x</SiteShell>);
    expect(screen.getByRole("main")).not.toContainElement(screen.getByRole("banner"));
    expect(screen.getByRole("link", { name: "Skip to content" })).toHaveAttribute("href", "#content");
    expect(screen.getByRole("main")).toHaveAttribute("id", "content");
  });

  it("open TellZM for somebody who is signed in, and offer the sign-in until that is known", () => {
    Object.assign(state, { signedIn: true });
    const { rerender } = render(<SiteShell>x</SiteShell>);
    expect(screen.getByRole("link", { name: "Open TellZM" })).toHaveAttribute("href", "/");
    expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();

    Object.assign(state, { loaded: false });
    rerender(<SiteShell className="again">x</SiteShell>);
    expect(screen.queryByRole("link", { name: "Open TellZM" })).toBeNull();
    expect(screen.getByRole("link", { name: "Sign in" })).toBeInTheDocument();
  });

  it("have a menu for small screens that closes on Escape, on a choice and on a new page", () => {
    const { rerender } = render(<SiteShell>x</SiteShell>);
    const button = () => screen.getByRole("button", { name: /menu/ });
    const menu = () => document.getElementById("site-menu");
    expect(menu()).toBeNull();

    fireEvent.click(button());
    expect(button()).toHaveAttribute("aria-expanded", "true");
    for (const link of siteNavigation.en.header) {
      expect(within(menu()!).getByRole("link", { name: link.label })).toHaveAttribute("href", link.href);
    }
    fireEvent.keyDown(menu()!, { key: "Escape" });
    expect(menu()).toBeNull();
    expect(button()).toHaveFocus();

    fireEvent.click(button());
    fireEvent.click(within(menu()!).getByRole("link", { name: "Docs" }));
    expect(menu()).toBeNull();

    fireEvent.click(button());
    state.pathname = "/docs/mcp";
    rerender(<SiteShell className="again">x</SiteShell>);
    expect(menu()).toBeNull();
  });

  it("name in the community edition nothing but the docs and the sign-in", () => {
    for (const nav of Object.values(communityNavigation)) {
      expect(nav.header.map((link) => link.href)).toEqual(["/docs"]);
      expect(nav.footer).toEqual([]);
      expect(nav.signUp).toBeNull();
    }
  });

  it.skipIf(!HAS_CLOUD_TREE)("are the same on every page of the website: no page has a header or footer of its own", () => {
    const pages = [
      "app/(cloud)/blog/[lang]/layout.tsx",
      "app/(cloud)/contact/page.tsx",
      "app/(cloud)/security/page.tsx",
      "src/cloud/components/layout/LegalPage.tsx",
      "src/cloud/components/public/PricingView.tsx",
      "src/cloud/home/HomeClient.tsx",
      "app/not-found.tsx",
    ];
    for (const page of pages) {
      const source = readFileSync(join(APP, "..", page), "utf8");
      expect(source, page).toContain("<SiteShell");
      expect(source, page).not.toMatch(/<(header|footer)\b/);
    }
  });
});
