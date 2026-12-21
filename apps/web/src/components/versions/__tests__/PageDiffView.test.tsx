/**
 * Spec 079, T048: a page version is shown as the Markdown of each block (the
 * package reader), whatever shape the block was stored in, and that Markdown is
 * text, never HTML (R-B14).
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { PageBlockDTO, PageSnapshotPayload } from "@axon/shared-types";
import { PageDiffView } from "../PageDiffView";

afterEach(cleanup);

function row(id: string, type: string, content: unknown, props: Record<string, unknown> = {}): PageBlockDTO {
  return {
    id,
    pageId: "p1",
    parentBlockId: null,
    type: type as PageBlockDTO["type"],
    content,
    props,
    position: 0,
    direction: "auto",
    createdById: "u1",
    updatedById: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

function payload(blocks: PageBlockDTO[]): PageSnapshotPayload {
  return { entityType: "PAGE", title: "Plan", blocks };
}

describe("PageDiffView", () => {
  it("shows each block as its Markdown: a stored node, a legacy string and a legacy list row read the same way", () => {
    const { container } = render(
      <PageDiffView
        payload={payload([
          row("b1", "heading", { type: "heading", content: [{ type: "text", text: "Goals" }] }, { level: 2 }),
          row("b2", "paragraph", {
            type: "paragraph",
            content: [
              { type: "text", text: "Ship " },
              { type: "text", marks: [{ type: "bold" }], text: "now" },
            ],
          }),
          row("b3", "paragraph", "legacy text"),
          row("b4", "bulletListItem", { text: "first item" }),
        ])}
      />,
    );
    expect(container.textContent).not.toContain('"type"');
    const shown = [...container.querySelectorAll("[data-block-markdown]")].map((el) => el.textContent);
    expect(shown).toEqual(["## Goals", "Ship **now**", "legacy text", "- first item"]);
  });

  it("Markdown is text: markup in a block is not rendered as HTML", () => {
    const { container } = render(<PageDiffView payload={payload([row("b1", "paragraph", "<b>bold</b> <img src=x onerror=alert(1)>")])} />);
    expect(container.querySelector("b")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("[data-block-markdown]")?.textContent).toContain("<b>bold</b>");
  });
});
