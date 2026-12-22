/** What a hidden feature looks like in the browser (spec 081, T080). */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const edition = vi.hoisted(() => ({ hiddenFeatures: [] as readonly string[] }));
vi.mock("@edition/hidden-features", () => edition);
vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/ws/settings/general",
  useParams: () => ({}),
  notFound: () => {
    throw new Error("page not found");
  },
}));
vi.mock("../../hooks/useWorkspace", () => ({
  useWorkspaceBySlug: () => ({ data: { isPersonal: false } }),
  useWorkspaces: () => ({ data: [], isLoading: false }),
}));
vi.mock("../../hooks/useCapabilities", () => ({ useMyCapabilities: () => ({ hasCapability: () => true }) }));
vi.mock("../../hooks/useCompanySlug", () => ({ useCompanySlug: () => "acme" }));

import PublishPage from "../../../app/(app)/[workspaceSlug]/pages/publish/page";
import PortalsPage from "../../../app/(app)/[workspaceSlug]/portals/page";
import SettingsLayout from "../../../app/(app)/[workspaceSlug]/settings/layout";
import RecurringSettingsPage from "../../../app/(app)/[workspaceSlug]/settings/recurring/page";
import PublicPublishedPage from "../../../app/p/[workspaceSlug]/[pageSlug]/page";
import { isWorkflowPartShown } from "../../lib/hidden-features";
import { routeParams } from "../../__tests__/route-params";

// Not a plain import: in a package without the cloud this is the very module that is mocked.
const { hiddenFeatures: hiddenHere } = await vi.importActual<typeof import("../hidden-features")>("../hidden-features");

const params = routeParams({ workspaceSlug: "ws" });

function settingsMenu() {
  render(
    <SettingsLayout params={params}>
      <div />
    </SettingsLayout>,
  );
}

describe("in the community edition", () => {
  beforeEach(() => {
    edition.hiddenFeatures = hiddenHere;
  });

  it("pages of a hidden feature do not exist", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const page of [
      <PublishPage key="1" params={params} />,
      <PortalsPage key="2" params={params} />,
      <RecurringSettingsPage key="3" params={params} />,
    ]) {
      expect(() => render(page)).toThrow("page not found");
    }
    await expect(PublicPublishedPage({ params: routeParams({ workspaceSlug: "ws", pageSlug: "p" }) })).rejects.toThrow("page not found");
  });

  it("the settings menu has no recurring tasks", () => {
    settingsMenu();
    expect(screen.queryByRole("link", { name: "Recurring" })).toBeNull();
    expect(screen.getByRole("link", { name: "General" })).toBeInTheDocument();
  });

  it("workflows do not offer parts that cannot do anything", () => {
    expect(isWorkflowPartShown("page.published")).toBe(false);
    expect(isWorkflowPartShown("project.create_from_template")).toBe(false);
    expect(isWorkflowPartShown("task.created")).toBe(true);
  });
});

describe("on the cloud", () => {
  beforeEach(() => {
    edition.hiddenFeatures = [];
  });

  it("everything is there", () => {
    settingsMenu();
    expect(screen.getByRole("link", { name: "Recurring" })).toBeInTheDocument();
    expect(isWorkflowPartShown("page.published")).toBe(true);
    expect(isWorkflowPartShown("project.create_from_template")).toBe(true);
  });
});
