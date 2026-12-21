// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

import { WorkspaceExportExclusions } from "../../components/account/WorkspaceExportExclusions";

describe("WorkspaceExportExclusions", () => {
  afterEach(() => {
    cleanup();
  });

  it("names what the workspace export leaves out, in a real list", () => {
    render(<WorkspaceExportExclusions />);

    expect(screen.getByText("Not included in this export:")).toBeTruthy();

    const list = screen.getByRole("list");
    expect(list.tagName).toBe("UL");
    const items = within(list).getAllByRole("listitem");
    expect(items.length).toBeGreaterThan(0);
  });

  it("names comments on tasks and pages among the exclusions", () => {
    render(<WorkspaceExportExclusions />);

    const list = screen.getByRole("list");
    expect(within(list).getByText(/comments on tasks and pages/i)).toBeTruthy();
  });

  it("says that files above the size limits are named in manifest.json", () => {
    render(<WorkspaceExportExclusions />);

    expect(screen.getByText(/size limits are skipped/i).textContent).toMatch(/manifest\.json/);
  });
});
