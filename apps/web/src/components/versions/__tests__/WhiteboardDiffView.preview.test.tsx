/**
 * A version's stored preview is any text that starts with `<svg`. It is shown
 * as an image (an SVG loaded as an image runs no script), never inserted as
 * markup, so nothing from the stored text becomes an element of the page.
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { Scene } from "@axon/shared-types";
import { WhiteboardDiffView } from "../WhiteboardDiffView";

const scene: Scene = { shapes: [], connections: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 }, schemaVersion: 1 };

afterEach(cleanup);

const STORED = [
  "<svg></svg><img src=x onerror=alert(1)>",
  "<svg><image href=x onerror=alert(1) /></svg>",
];

describe("WhiteboardDiffView preview", () => {
  it.each(STORED)("shows %j as an image and inserts none of it", (thumbnailSvg) => {
    const { container } = render(
      <WhiteboardDiffView payload={{ entityType: "WHITEBOARD", title: "Board", scene, thumbnailSvg }} />,
    );
    expect(container.querySelector("svg")).toBeNull();
    expect(container.querySelector("image")).toBeNull();
    expect(container.querySelector("[onerror]")).toBeNull();
    const images = container.querySelectorAll("img");
    expect(images).toHaveLength(1);
    const preview = screen.getByRole("img", { name: "Preview of this version of Board" });
    const src = preview.getAttribute("src") ?? "";
    expect(src.startsWith("data:image/svg+xml;charset=utf-8,")).toBe(true);
    expect(decodeURIComponent(src.slice("data:image/svg+xml;charset=utf-8,".length))).toBe(thumbnailSvg);
  });

  it("still says when there is no preview", () => {
    render(<WhiteboardDiffView payload={{ entityType: "WHITEBOARD", title: "Board", scene, thumbnailSvg: null }} />);
    expect(screen.getByText("No thumbnail captured for this version.")).toBeInTheDocument();
  });
});
