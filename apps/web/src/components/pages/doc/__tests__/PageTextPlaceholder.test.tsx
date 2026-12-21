/**
 * T100 — the page editor is loaded on demand; meanwhile the page's text is
 * shown read-only where the editor will be, in the editor's frame, and
 * nothing can be typed into it.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { PageTextPlaceholder } from "../PageTextPlaceholder";
import { LazyPageDocEditor } from "../LazyPageDocEditor";
import { editorElement, editorIn, nextTestUser, pageDTO, row, stubFetch, testClient } from "./editorHarness";

vi.mock("../../../../lib/socket", () => ({ getSocket: () => null }));
vi.mock("../../../../lib/navigate", () => ({ reloadPage: vi.fn(), assignLocation: vi.fn() }));
vi.mock("../../../../lib/upload", () => ({ uploadWorkspaceFile: vi.fn() }));

const here = dirname(fileURLToPath(import.meta.url));

beforeEach(() => {
  notifyManager.setScheduler((cb) => cb());
});

afterEach(() => {
  cleanup();
  nextTestUser();
  vi.unstubAllGlobals();
});

const doc = (...content: unknown[]) => ({ type: "doc", content });

function rows() {
  return [
    row("h", "heading", { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Plan" }] }, 0, { props: { level: 1 } }),
    row("p", "paragraph", { type: "paragraph", content: [{ type: "text", text: "Ship it", marks: [{ type: "bold" }] }] }, 1),
    row("l", "bulletListItem", { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "first item" }] }] }] }, 2),
    row("t", "table", { type: "table", content: [{ type: "tableRow", content: [{ type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "cell" }] }] }] }] }, 3),
    row("old", "paragraph", { text: "an old row" }, 4),
    row("f", "form", {}, 5, { props: { title: "Survey" } }),
    row("q", "quote", "quoted", 6),
  ];
}

describe("PageTextPlaceholder", () => {
  it("draws the page's text by kind, in order, with the editor's content styles", () => {
    const { container } = render(<PageTextPlaceholder page={pageDTO(rows())} />);
    const text = container.querySelector(".page-doc-content .page-doc-text");
    expect(text).not.toBeNull();
    expect(text?.querySelector("h1")?.textContent).toBe("Plan");
    expect(text?.querySelector("p strong")?.textContent).toBe("Ship it");
    expect(text?.querySelector("ul > li")?.textContent).toBe("first item");
    expect(text?.querySelector("table td")?.textContent).toBe("cell");
    expect(text?.querySelector("blockquote")?.textContent).toBe("quoted");
    expect(text?.textContent).toContain("an old row");
    // A form is drawn by its own component once the editor is there: a quiet box until then.
    expect(text?.querySelector("[data-island]")).not.toBeNull();
    expect(text?.textContent?.indexOf("Plan")).toBeLessThan(text?.textContent?.indexOf("an old row") ?? -1);
  });

  it("cannot be typed into: nothing editable, no editor, busy", () => {
    const { container } = render(<PageTextPlaceholder page={pageDTO(rows())} />);
    expect(container.querySelector("[contenteditable]")).toBeNull();
    expect(container.querySelector(".ProseMirror")).toBeNull();
    expect(container.querySelector("textarea, input:not([disabled])")).toBeNull();
    expect(container.querySelector("[aria-busy='true']")).not.toBeNull();
  });

  it("keeps the toolbar's space for someone who may edit, and none for a reader", () => {
    const { container, rerender } = render(<PageTextPlaceholder page={pageDTO(rows(), { canEdit: true })} />);
    expect(container.querySelector(".sticky.mb-2.border-b")).not.toBeNull();
    rerender(<PageTextPlaceholder page={pageDTO(rows(), { canEdit: false })} />);
    expect(container.querySelector(".sticky.mb-2.border-b")).toBeNull();
  });

  it("never fails on rows of unexpected shapes", () => {
    const odd = [
      row("a", "paragraph", null, 0),
      row("b", "paragraph", 42, 1),
      row("c", "heading", { type: "heading", content: "not a list" }, 2),
      row("d", "paragraph", doc({ type: "paragraph", content: [{ type: "text" }] }), 3),
    ];
    expect(() => render(<PageTextPlaceholder page={pageDTO(odd)} />)).not.toThrow();
  });
});

describe("LazyPageDocEditor", () => {
  it("shows the page's text at once, then the editor in its place", { timeout: 30_000 }, async () => {
    try {
      const net = stubFetch();
      const client = testClient();
      const page = pageDTO([row("p1", "paragraph", { text: "Hello there" }, 0)]);
      net.serve(page);
      client.setQueryData(["pages", "detail", page.id], page);
      const { container } = render(
        <QueryClientProvider client={client}>
          <LazyPageDocEditor page={page} mode="rest" />
        </QueryClientProvider>,
      );
      // Before the editor's code has arrived: the text, read-only.
      expect(container.querySelector("[data-page-doc-placeholder]")?.textContent).toContain("Hello there");
      expect(editorElement(container)).toBeNull();
      // The editor's module is transformed on first use: real time, up to 15 s.
      const deadline = performance.now() + 15_000;
      while (editorElement(container) === null && performance.now() < deadline) {
        await act(async () => {
          await new Promise<void>((done) => setTimeout(done, 20));
        });
      }
      const editor = editorIn(container);
      expect(editor.state.doc.textContent).toContain("Hello there");
      expect(container.querySelector("[data-page-doc-placeholder]")).toBeNull();
      expect(screen.getByRole("textbox")).toBeTruthy();
    } finally {
      cleanup();
    }
  });

  it("the page route loads the editor on demand: no static import of the editor module", () => {
    const route = readFileSync(resolve(here, "../../../../../app/(app)/[workspaceSlug]/pages/[pageId]/page.tsx"), "utf8");
    expect(route).toContain("LazyPageDocEditor");
    expect(route).not.toMatch(/from "[^"]*\/doc\/PageDocEditor"/);
    const lazy = readFileSync(resolve(here, "../LazyPageDocEditor.tsx"), "utf8");
    // Only a type comes from the editor module statically; the module itself through next/dynamic.
    expect(lazy).toMatch(/import type \{ PageDocEditorProps \} from "\.\/PageDocEditor"/);
    expect(lazy).not.toMatch(/^import \{[^}]*\} from "\.\/PageDocEditor"/m);
    expect(lazy).toContain('import("./PageDocEditor")');
  });
});
