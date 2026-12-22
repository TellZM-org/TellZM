// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectInsightDTO } from "@axon/shared-types";
import { ProjectCard } from "../ProjectCard";

const base: ProjectInsightDTO = {
  id: "p1",
  name: "Alpha",
  slug: "alpha",
  workspaceSlug: "main",
  color: null,
  health: "on_track",
  overdueCount: 0,
  totalTasks: 3,
  openTasks: 2,
  inProgressTasks: 1,
  doneTasks: 1,
  completionPercent: 33,
  lastActivityAt: null,
  isStale: false,
  hasUnassigned: false,
};

afterEach(cleanup);

describe("ProjectCard health badge", () => {
  it('uses theme warning tokens for the Unassigned badge, not orange-500', () => {
    const { container } = render(
      <ProjectCard project={{ ...base, health: "at_risk" }} />,
    );
    expect(screen.getByText("Unassigned")).toBeTruthy();
    const badge = container.querySelector(".rounded-full");
    expect(badge?.className).toContain("text-warning");
    expect(badge?.className).toContain("bg-warning/10");
    expect(badge?.className).not.toContain("orange-500");
  });

  it.each([
    ["on_track", "On Track", "bg-success"],
    ["stale", "Stale", "bg-warning"],
  ] as const)("gives the solid %s badge a text colour that follows the theme", (health, label, fill) => {
    render(<ProjectCard project={{ ...base, health }} />);
    const classes = screen.getByText(label).className.split(/\s+/);
    expect(classes).toContain(fill);
    expect(classes).toContain("text-bg");
    expect(classes).not.toContain("text-black");
  });
});
