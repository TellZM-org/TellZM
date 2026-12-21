/** Task fields, process template links and task attachments link only safe addresses. */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { UrlField } from "../fields/UrlField";
import { TemplateLinksField } from "../ProcessGuidanceSection";
import { AttachmentSection } from "../AttachmentSection";

afterEach(cleanup);

describe("UrlField", () => {
  it("links a safe address", () => {
    render(<UrlField value="https://example.com/a" mode="display" onChange={() => {}} />);
    expect(screen.getByRole("link")).toHaveAttribute("href", "https://example.com/a");
  });

  it("shows any other address as text", () => {
    const { container } = render(<UrlField value="javascript:alert(1)" mode="display" onChange={() => {}} />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("javascript:alert(1)")).toBeInTheDocument();
    expect(container.querySelector('a[href^="javascript"]')).toBeNull();
  });
});

describe("process template links", () => {
  it("links a safe address and shows any other as text", () => {
    const { container } = render(
      <TemplateLinksField
        links={[
          { label: "Form", url: "https://example.com/form" },
          { label: "Run me", url: "javascript:alert(1)" },
        ]}
        onChange={() => {}}
      />,
    );
    expect(screen.getByRole("link", { name: "Form" })).toHaveAttribute("href", "https://example.com/form");
    expect(screen.queryByRole("link", { name: "Run me" })).toBeNull();
    expect(screen.getByText("Run me")).toBeInTheDocument();
    expect(container.querySelector('a[href^="javascript"]')).toBeNull();
  });
});

describe("AttachmentSection", () => {
  it("offers a download only for a safe address", () => {
    const { container } = render(
      <AttachmentSection
        attachments={[
          { id: "a1", name: "ok.pdf", url: "/uploads/ok.pdf", sizeBytes: 10, mimeType: "application/pdf" },
          { id: "a2", name: "bad.pdf", url: "javascript:alert(1)", sizeBytes: 10, mimeType: "application/pdf" },
        ]}
      />,
    );
    expect(container.querySelector('a[href="/uploads/ok.pdf"]')).not.toBeNull();
    expect(container.querySelector('a[href^="javascript"]')).toBeNull();
    expect(screen.getByText("bad.pdf")).toBeInTheDocument();
  });
});
