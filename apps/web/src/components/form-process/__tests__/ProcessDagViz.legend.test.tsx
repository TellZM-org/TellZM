// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { ProcessDagLegend } from "../ProcessDagViz";
import { render, screen } from "@testing-library/react";

describe("ProcessDagLegend", () => {
  it("renders outside the flow viewport (not absolutely positioned over nodes)", () => {
    const { container } = render(<ProcessDagLegend />);
    const legend = screen.getByTestId("process-dag-legend");
    expect(legend.className).not.toContain("absolute");
    expect(container.querySelector(".react-flow")).toBeNull();
  });
});