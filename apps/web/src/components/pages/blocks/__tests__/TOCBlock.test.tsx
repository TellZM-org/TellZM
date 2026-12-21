/**
 * Spec 079, T046: the table of contents reads headings in the stored format
 * (a heading node, `props.level`) and in the shapes stored before it (a
 * string), and a click scrolls to the heading's node view, which carries
 * `data-block-id` (T022).
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TOCBlock } from "../TOCBlock";

const originalScroll = Element.prototype.scrollIntoView;

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  Element.prototype.scrollIntoView = originalScroll;
});

const toc = { id: "toc-1", type: "tableOfContents", content: {}, props: {}, direction: "auto" };

const canonicalHeading = {
  id: "h-canonical",
  type: "heading",
  content: {
    type: "heading",
    content: [
      { type: "text", text: "Plan " },
      { type: "text", marks: [{ type: "bold" }], text: "for Q3" },
    ],
  },
  props: { level: 1 },
  direction: "auto",
};

const legacyHeading = { id: "h-legacy", type: "heading", content: "Risks", props: { level: 2 }, direction: "auto" };

describe("TOCBlock", () => {
  it("lists a heading stored as a document node and one stored as a string, with their text", () => {
    render(<TOCBlock block={toc} readOnly onUpdate={() => {}} allBlocks={[canonicalHeading, legacyHeading]} />);
    expect(screen.getByRole("button", { name: "Plan for Q3" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Risks" })).toBeInTheDocument();
    expect(screen.queryByText("Untitled")).toBeNull();
  });

  it("indents by the heading level", () => {
    render(<TOCBlock block={toc} readOnly onUpdate={() => {}} allBlocks={[canonicalHeading, legacyHeading]} />);
    expect(screen.getByRole("button", { name: "Plan for Q3" }).closest("li")).toHaveStyle({ paddingLeft: "0px" });
    expect(screen.getByRole("button", { name: "Risks" }).closest("li")).toHaveStyle({ paddingLeft: "12px" });
  });

  it("a click scrolls to the element whose data-block-id is the heading's id", () => {
    const target = document.createElement("h1");
    target.setAttribute("data-block-id", "h-canonical");
    const other = document.createElement("h2");
    other.setAttribute("data-block-id", "h-legacy");
    document.body.append(target, other);
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function scrollIntoView(this: Element) {
      scrolled.push(this);
    };

    render(<TOCBlock block={toc} readOnly onUpdate={() => {}} allBlocks={[canonicalHeading, legacyHeading]} />);
    fireEvent.click(screen.getByRole("button", { name: "Plan for Q3" }));
    expect(scrolled).toEqual([target]);
    fireEvent.click(screen.getByRole("button", { name: "Risks" }));
    expect(scrolled).toEqual([target, other]);
  });
});
