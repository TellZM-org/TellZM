import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { WhiteboardThumbnail } from "../WhiteboardThumbnail";

describe("WhiteboardThumbnail", () => {
  it("labels an empty diagram differently from an empty whiteboard", () => {
    const { rerender } = render(<WhiteboardThumbnail url={null} kind="whiteboard" />);
    expect(screen.getByText("Empty whiteboard")).toBeTruthy();
    rerender(<WhiteboardThumbnail url={null} kind="diagram" />);
    expect(screen.getByText("Empty diagram")).toBeTruthy();
  });
});