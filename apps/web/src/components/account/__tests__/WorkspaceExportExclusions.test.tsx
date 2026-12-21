// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../lib/hidden-features", () => ({
  isFeatureHidden: (key: string) => key === "guest_portals" || key === "page_publish",
}));
import { render, screen } from "@testing-library/react";
import { WorkspaceExportExclusions } from "../WorkspaceExportExclusions";

describe("WorkspaceExportExclusions", () => {
  it("omits guest portals and public page links on community", () => {
    render(<WorkspaceExportExclusions />);
    const text = screen.getByRole("list").textContent ?? "";
    expect(text).not.toMatch(/guest portal/i);
    expect(text).not.toMatch(/public page link/i);
    expect(text).toMatch(/integrations/i);
  });
});