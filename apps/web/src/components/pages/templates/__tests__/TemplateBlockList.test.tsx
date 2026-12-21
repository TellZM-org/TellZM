/**
 * Spec 079, phase 8: the template editor's content tab lists a template's
 * blocks with their text, read with the package reader whatever shape they are
 * stored in (the API hands them out in the one block format, T047; a version
 * published earlier may hold strings or `{text}`), and shows it as text.
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { TemplateBlockList } from "../TemplateBlockList";

afterEach(cleanup);

describe("TemplateBlockList", () => {
  it("shows the text of a canonical block, a legacy string and a legacy {text}, and a dash for a block with none", () => {
    const { container } = render(
      <TemplateBlockList
        blocks={[
          { type: "heading", content: { type: "heading", content: [{ type: "text", text: "Plan for {{name}}" }] }, props: { level: 1 } },
          { type: "paragraph", content: "A string paragraph" },
          { type: "bulletListItem", content: { text: "A **bold** item" } },
          { type: "divider", content: {}, props: {} },
        ]}
      />,
    );
    const texts = [...container.querySelectorAll("[data-template-block-text]")].map((el) => el.textContent);
    expect(texts).toEqual(["Plan for {{name}}", "A string paragraph", "A bold item", "—"]);
    const types = [...container.querySelectorAll("[data-template-block-type]")].map((el) => el.textContent);
    expect(types).toEqual(["heading", "paragraph", "bulletListItem", "divider"]);
  });

  it("text is never set as HTML", () => {
    const { container } = render(<TemplateBlockList blocks={[{ type: "paragraph", content: "<img src=x onerror=alert(1)>" }]} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("[data-template-block-text]")?.textContent).toBe("<img src=x onerror=alert(1)>");
  });

  it("says so when there are no blocks", () => {
    const { getByText } = render(<TemplateBlockList blocks={[]} />);
    expect(getByText("No content blocks in this template version.")).toBeInTheDocument();
  });
});
