/** A guidance block's stored links are links only when the address is safe. */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { GuidanceBlock } from "../GuidanceBlock";

afterEach(cleanup);

describe("GuidanceBlock links", () => {
  it("links a safe address and shows any other as text", () => {
    const content = {
      recipe: "",
      quickNotes: "",
      decisionTree: "",
      links: [
        { label: "Spec", url: "https://example.com/spec" },
        { label: "Run me", url: "javascript:alert(1)" },
      ],
    };
    const { container } = render(<GuidanceBlock block={{ content, props: {} }} readOnly onUpdate={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /links/i }));
    expect(screen.getByRole("link", { name: "Spec" })).toHaveAttribute("href", "https://example.com/spec");
    expect(screen.queryByRole("link", { name: "Run me" })).toBeNull();
    expect(screen.getByText("Run me")).toBeInTheDocument();
    expect(container.querySelector('a[href^="javascript"]')).toBeNull();
  });
});
