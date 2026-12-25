import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GuidePreferenceSchema } from "@axon/shared-types";
import { NAV_ITEMS } from "../../../lib/nav-items";
import { chaptersFor, GUIDE_CHAPTERS } from "../chapters";

const WEB = join(__dirname, "../../../..");
const sources = (dir: string): string[] =>
  readdirSync(join(WEB, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === "__tests__" || path === "src/components/guide" ? [] : sources(path);
    return entry.name.endsWith(".tsx") ? [readFileSync(join(WEB, path), "utf8")] : [];
  });
const code = [...sources("src/components"), ...sources("app")].join("\n");
const steps = GUIDE_CHAPTERS.flatMap((chapter) => chapter.steps);
const everything = { capabilities: {}, isGuest: false, isPersonal: false };

describe("the guide", () => {
  it("points only at elements that are marked on a screen", () => {
    const menu = new Set(NAV_ITEMS.map(({ href }) => `nav-${href}`));
    const settings = readFileSync(join(WEB, "app/(app)/[workspaceSlug]/settings/layout.tsx"), "utf8");
    const isMarked = (target: string) =>
      code.includes(`data-guide="${target}"`) ||
      menu.has(target) ||
      (target.startsWith("settings-") && settings.includes(`href: "${target.slice("settings-".length)}"`));
    expect(steps.flatMap(({ target }) => (target && !isMarked(target) ? [target] : []))).toEqual([]);
  });

  it("opens only screens that exist", () => {
    const file = (path: string) => join(WEB, "app/(app)/[workspaceSlug]", path.replace(":project", "[projectId]"), "page.tsx");
    expect(steps.flatMap(({ path }) => (path && !existsSync(file(path)) ? [path] : []))).toEqual([]);
  });

  it("names a help page of both editions", () => {
    const missing = GUIDE_CHAPTERS.flatMap(({ more }) => {
      if (!more) return [];
      const file = `${more.href.replace("/docs/", "")}.md`;
      return existsSync(join(WEB, "content/docs", file)) ? [] : [file];
    });
    expect(missing).toEqual([]);
  });

  it("explains every module of the menu, with the right the menu asks for", () => {
    for (const item of NAV_ITEMS) {
      const step = steps.find(({ target }) => target === `nav-${item.href}`);
      expect(step, item.label).toBeDefined();
      expect([step?.capability, step?.notForGuests], item.label).toEqual([item.capability, item.notForGuests]);
    }
  });

  it("has different ids that fit into the stored progress", () => {
    const ids = GUIDE_CHAPTERS.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(GuidePreferenceSchema.safeParse({ welcomed: true, done: ids }).success).toBe(true);
  });
});

describe("the guide for one person", () => {
  const ids = (reader: Parameters<typeof chaptersFor>[0]) => chaptersFor(reader).map(({ id }) => id);

  it("shows everything to an owner", () => {
    expect(ids(everything)).toEqual(GUIDE_CHAPTERS.map(({ id }) => id));
  });

  it("leaves out what a guest cannot open", () => {
    const none = ["view_routines", "view_forms", "view_formulas", "view_reports", "view_processes"].map((key) => [key, "none"]);
    const off = ["create_projects", "create_tasks", "manage_workflows", "invite_members", "manage_roles", "manage_teams", "use_mcp_tools"].map((key) => [key, false]);
    const capabilities = { view_projects: "own", ...Object.fromEntries([...none, ...off]) };
    const guest = chaptersFor({ capabilities, isGuest: true, isPersonal: false });
    expect(guest.map(({ id }) => id)).toEqual(["start", "projects", "plan", "write", "automate"]);
    const targets = guest.flatMap((chapter) => chapter.steps.map(({ target }) => target));
    expect(targets).not.toContain("new-project");
    expect(targets).not.toContain("add-task");
    expect(targets).not.toContain("nav-data");
  });

  it("does not speak of inviting people in a personal workspace", () => {
    expect(ids({ ...everything, isPersonal: true })).not.toContain("people");
  });
});
