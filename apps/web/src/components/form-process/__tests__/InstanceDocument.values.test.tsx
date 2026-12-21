/**
 * The process document (also opened by the server's own browser to make the
 * PDF) shows a rich-text answer through the fixed-tag renderer, so stored
 * HTML is text, and shows a stored address as a link only when it is safe.
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { InstanceDocument } from "../document/InstanceDocument";
import type { InstanceDocumentProps } from "../document/InstanceDocument";

afterEach(cleanup);

function instanceWith(values: Record<string, unknown>, fields: InstanceDocumentProps["instance"]["masterFields"]): InstanceDocumentProps["instance"] {
  return {
    id: "inst_0000000001",
    templateName: "Purchase request",
    masterRecordValues: values,
    masterRecordName: "PR-1",
    masterFields: fields,
    nodes: [],
    nodeStates: [],
    completedNodes: [],
    transitionLog: [],
    formsById: {},
    submissionsById: {},
    comments: [],
    triggeredBy: { id: "u1", name: "Amal" },
    triggeredAt: "2026-12-01T10:00:00.000Z",
    slaDeadline: null,
    status: "in_progress",
    workspaceSlug: "acme",
    workspaceName: "Acme",
  };
}

describe("InstanceDocument values", () => {
  it("shows a rich-text string that holds HTML as text, with no element from it", () => {
    const stored = '<p>Hi</p><script>window.__ran = 1</script><img src=x onerror="window.__ran = 2">';
    const { container } = render(
      <InstanceDocument instance={instanceWith({ f1: stored }, [{ id: "f1", key: "notes", name: "Notes", type: "rich_text" }])} />,
    );
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("[onerror]")).toBeNull();
    expect(container.querySelector(".doc-rich")?.textContent).toContain("<script>");
  });

  it("shows a rich-text document with its formatting", () => {
    const doc = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Bold", marks: [{ type: "bold" }] }] },
        { type: "paragraph", content: [{ type: "text", text: "bad", marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }] }] },
      ],
    };
    const { container } = render(
      <InstanceDocument instance={instanceWith({ f1: doc }, [{ id: "f1", key: "notes", name: "Notes", type: "rich_text" }])} />,
    );
    expect(container.querySelector(".doc-rich strong")?.textContent).toBe("Bold");
    expect(container.querySelector(".doc-rich a")).toBeNull();
  });

  it("links a safe address and shows any other as text", () => {
    render(
      <InstanceDocument
        instance={instanceWith(
          { u1: "https://example.com/spec", u2: "javascript:alert(1)" },
          [
            { id: "u1", key: "spec", name: "Spec", type: "url" },
            { id: "u2", key: "bad", name: "Bad", type: "url" },
          ],
        )}
      />,
    );
    expect(screen.getByRole("link", { name: "https://example.com/spec" })).toHaveAttribute("href", "https://example.com/spec");
    expect(screen.queryByRole("link", { name: "javascript:alert(1)" })).toBeNull();
    expect(screen.getByText("javascript:alert(1)")).toBeInTheDocument();
  });
});
