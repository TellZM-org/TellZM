/**
 * T021 — the existing island components inside the page document.
 *
 * `IslandView` renders the component for `attrs.blockType`, hands it a block
 * built from the node (`blockId`, `content`, `props`) and writes the
 * component's changes back as node attributes.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Editor, Extension } from "@tiptap/core";
import { NodeSelection, Plugin } from "@tiptap/pm/state";
import { pageDocExtensions } from "@axon/page-doc";
import { api } from "../../../../lib/api-client";
import { IslandView } from "../IslandView";
import { EmbedBlock } from "../../blocks/EmbedBlock";
import { destroyMounted, doc, island, mountDoc, paragraph, topNode } from "./harness";

vi.mock("../../../../lib/api-client", () => ({
  api: {
    get: vi.fn(() => new Promise(() => {})),
    post: vi.fn(() => new Promise(() => {})),
    patch: vi.fn(() => new Promise(() => {})),
    put: vi.fn(() => new Promise(() => {})),
    delete: vi.fn(() => new Promise(() => {})),
  },
  ApiError: class ApiError extends Error {},
}));

// The real EmbedBlock, wrapped in a spy so the block it receives can be read.
vi.mock("../../blocks/EmbedBlock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../blocks/EmbedBlock")>();
  return { EmbedBlock: vi.fn(actual.EmbedBlock) };
});

const embedProps = { sourceType: "base_table", sourceId: "tbl-1", viewConfig: { layout: "table" } };
const embedContent = { note: "kept as stored" };

type EmbedCall = Parameters<typeof EmbedBlock>[0];

function lastEmbedCall(): EmbedCall {
  const calls = vi.mocked(EmbedBlock).mock.calls;
  const call = calls[calls.length - 1];
  if (call === undefined) throw new Error("EmbedBlock was not rendered");
  return call[0];
}

function embedCallsFor(id: string | undefined): EmbedCall[] {
  return vi.mocked(EmbedBlock).mock.calls.map(([props]) => props).filter((props) => props.block.id === id);
}

afterEach(() => {
  cleanup();
  destroyMounted();
  vi.mocked(EmbedBlock).mockClear();
});

describe("IslandView", () => {
  it("offers to choose a formula where none is chosen, and opens nothing by itself", async () => {
    vi.mocked(api.get).mockResolvedValue([{ id: "f1", name: "Delivery note", status: "published" }]);
    const { editor } = mountDoc(doc(paragraph("p1", "before"), island("blk-f", "formula", {}, {})));
    const choose = await screen.findByRole("button", { name: "Choose formula…" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(choose);
    fireEvent.click(await screen.findByText("Delivery note"));
    await waitFor(() => expect(topNode(editor, "blk-f").attrs.props).toEqual({ formulaId: "f1" }));
    vi.mocked(api.get).mockImplementation(() => new Promise(() => {}));
  });

  it("renders EmbedBlock for an embed island with the node's id and its props unchanged", async () => {
    const { editor } = mountDoc(doc(paragraph("p1", "before"), island("blk-embed", "embed", embedContent, embedProps)));
    await screen.findByTitle("Configure");

    const call = lastEmbedCall();
    expect(call.block.id).toBe("blk-embed");
    expect(call.block.type).toBe("embed");
    expect(call.block.props).toEqual(embedProps);
    expect(call.block.content).toEqual(embedContent);
    expect(call.readOnly).toBe(false);
    // Rendering wrote nothing back.
    expect(topNode(editor, "blk-embed").attrs.props).toEqual(embedProps);
    expect(topNode(editor, "blk-embed").attrs.content).toEqual(embedContent);
  });

  it("writes a settings change back with only the attribute that changed", async () => {
    const editor = new Editor({
      extensions: pageDocExtensions(),
      content: doc(island("btn", "button", { untouched: true }, { label: "Go", color: "accent" })),
    });
    const node = editor.state.doc.child(0);
    const updateAttributes = vi.fn();
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <IslandView
          node={node}
          editor={editor}
          getPos={() => 0}
          selected={false}
          updateAttributes={updateAttributes}
          options={{ pageId: "page-1", workspaceId: "ws-1", editable: true }}
        />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: /configure/i }));
    fireEvent.change(screen.getByDisplayValue("Go"), { target: { value: "Launch" } });

    expect(updateAttributes).toHaveBeenCalledTimes(1);
    expect(updateAttributes).toHaveBeenCalledWith({ props: { label: "Launch", color: "accent" } });
    editor.destroy();
  });

  it("stores the changed attribute in the document and leaves the other one as it was", async () => {
    const content = { untouched: true };
    const { editor } = mountDoc(doc(island("btn", "button", content, { label: "Go" })));
    fireEvent.click(await screen.findByRole("button", { name: /configure/i }));
    fireEvent.change(screen.getByDisplayValue("Go"), { target: { value: "Launch" } });

    const node = topNode(editor, "btn");
    expect(node.attrs.props).toEqual({ label: "Launch" });
    expect(node.attrs.content).toEqual(content);
    expect(node.attrs.blockId).toBe("btn");
  });

  it("passes id undefined to an island inside a column", async () => {
    mountDoc(
      doc(
        island("top-embed", "embed", null, embedProps),
        {
          type: "columnList",
          attrs: { blockId: "cols" },
          content: [
            { type: "column", content: [island(null, "embed", null, { ...embedProps, sourceId: "nested" })] },
            { type: "column", content: [paragraph(null, "right")] },
          ],
        },
      ),
    );
    await waitFor(() => expect(embedCallsFor(undefined).length).toBeGreaterThan(0));

    const nested = embedCallsFor(undefined).at(-1);
    expect(nested?.block.props).toEqual({ ...embedProps, sourceId: "nested" });
    expect(embedCallsFor("top-embed").length).toBeGreaterThan(0);
  });

  it("shows no settings controls when the document is not editable", async () => {
    mountDoc(
      doc(island("blk-embed", "embed", null, embedProps), island("btn", "button", null, { label: "Go" })),
      { editable: false },
    );
    await screen.findByRole("button", { name: "Go" });
    await waitFor(() => expect(embedCallsFor("blk-embed").length).toBeGreaterThan(0));

    expect(lastEmbedCall().readOnly).toBe(true);
    expect(screen.queryByTitle("Configure")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /configure/i })).not.toBeInTheDocument();
  });

  it("shows an opaque row as a quiet read-only placeholder and never writes it", async () => {
    const { editor, transactions, container } = mountDoc(
      doc(paragraph("p1", "before"), { type: "island", attrs: { blockId: "kept-row", blockType: "page-live:opaque", content: null, props: null } }),
    );
    expect(await screen.findByText("This block can't be shown here. Its content is kept.")).toBeInTheDocument();
    const view = container.querySelector('[data-block-id="kept-row"]');
    expect(view?.querySelector("button, input, textarea, select")).toBeNull();
    expect(transactions.filter((tr) => tr.docChanged)).toEqual([]);
    const node = topNode(editor, "kept-row");
    expect(node.attrs.blockType).toBe("page-live:opaque");
    expect(node.attrs.content).toBeNull();
    expect(node.attrs.props).toBeNull();
  });

  it("shows an island of an unknown type the same way, without throwing or writing", async () => {
    const content = { anything: [1, 2, 3] };
    const props = { odd: true };
    const { editor, transactions, container } = mountDoc(
      doc(island("future", "someFutureBlock", content, props), island("empty-type", "", null, null)),
    );
    await waitFor(() => expect(screen.getAllByText("This block can't be shown here. Its content is kept.")).toHaveLength(2));
    for (const id of ["future", "empty-type"]) {
      expect(container.querySelector(`[data-block-id="${id}"]`)?.querySelector("button, input, textarea, select")).toBeNull();
    }
    expect(transactions.filter((tr) => tr.docChanged)).toEqual([]);
    expect(topNode(editor, "future").attrs.content).toEqual(content);
    expect(topNode(editor, "future").attrs.props).toEqual(props);
  });

  it("shows the settings controls when the document is editable", async () => {
    mountDoc(doc(island("blk-embed", "embed", null, embedProps), island("btn", "button", null, { label: "Go" })));
    expect(await screen.findByTitle("Configure")).toBeInTheDocument();
    // The embed's settings button and the button block's "Configure".
    expect(screen.getAllByRole("button", { name: /configure/i })).toHaveLength(2);
  });
});

/** Records which DOM events reach the editor (ProseMirror runs these only for events no node view stopped). */
function eventRecorder(seen: string[]) {
  return Extension.create({
    name: "testEventRecorder",
    addProseMirrorPlugins() {
      return [
        new Plugin({
          props: {
            handleDOMEvents: {
              // jsdom has no layout, so ProseMirror's own click handling cannot run: record and stop here.
              mousedown: (_view, event) => {
                seen.push(`mousedown:${event.target instanceof Element ? event.target.getAttribute("data-test") ?? "" : ""}`);
                return true;
              },
              keydown: (_view, event) => {
                seen.push(`keydown:${event.key}`);
                return false;
              },
            },
          },
        }),
      ];
    },
  });
}

function islandPos(editor: Editor, id: string): number {
  let found = -1;
  editor.state.doc.forEach((node, offset) => {
    if (node.attrs.blockId === id) found = offset;
  });
  if (found < 0) throw new Error(`no island ${id}`);
  return found;
}

const bookmark = () => island("bm", "bookmark", { text: "A saved link" }, {});

describe("IslandView keeps its own clicks and keys", () => {
  it("a click inside an island's content does not select it, and the keys that follow never reach the editor", async () => {
    const seen: string[] = [];
    const { editor, container } = mountDoc(doc(paragraph("p1", "before"), bookmark()), { extensions: [eventRecorder(seen)] });
    const inner = await screen.findByText("A saved link");
    inner.setAttribute("data-test", "inner");
    editor.commands.setTextSelection(3);
    const before = editor.state.doc;

    fireEvent.mouseDown(inner);
    expect(seen).toEqual([]);
    const island = container.querySelector('[data-block-id="bm"]');
    expect(island?.contains(document.activeElement)).toBe(true);

    const focused = document.activeElement;
    if (focused === null) throw new Error("nothing has focus");
    fireEvent.keyDown(focused, { key: "r" });
    fireEvent.keyDown(focused, { key: "Backspace" });
    fireEvent.keyDown(focused, { key: "Delete" });
    expect(seen).toEqual([]);
    expect(editor.state.doc.eq(before)).toBe(true);
    expect(topNode(editor, "bm").attrs.blockType).toBe("bookmark");
  });

  it("a click on the island's frame reaches the editor, which can then select and delete it from the keyboard", async () => {
    const seen: string[] = [];
    const { editor, container } = mountDoc(doc(paragraph("p1", "before"), bookmark()), { extensions: [eventRecorder(seen)] });
    await screen.findByText("A saved link");
    const frame = container.querySelector<HTMLElement>('[data-block-id="bm"] [data-island]');
    if (frame === null) throw new Error("no island frame");
    frame.setAttribute("data-test", "frame");

    fireEvent.mouseDown(frame);
    expect(seen).toEqual(["mousedown:frame"]);

    // What ProseMirror's click handling does with that mousedown (it needs layout, which jsdom lacks).
    editor.commands.setNodeSelection(islandPos(editor, "bm"));
    fireEvent.keyDown(editor.view.dom, { key: "Backspace" });
    expect(editor.state.doc.childCount).toBe(1);
    expect(editor.state.doc.child(0).attrs.blockId).toBe("p1");
  });

  it("Escape inside an island gives the keyboard back to the editor with the island selected", async () => {
    const { editor, container } = mountDoc(doc(paragraph("p1", "before"), bookmark()));
    const inner = await screen.findByText("A saved link");
    fireEvent.mouseDown(inner);
    const focused = document.activeElement;
    if (focused === null || !container.contains(focused)) throw new Error("the island did not take focus");

    fireEvent.keyDown(focused, { key: "Escape" });
    const { selection } = editor.state;
    expect(selection).toBeInstanceOf(NodeSelection);
    expect(selection.from).toBe(islandPos(editor, "bm"));
    expect(container.querySelector('[data-block-id="bm"]')?.contains(document.activeElement)).toBe(false);
  });
});

describe("IslandView limits", () => {
  const formProps = { title: "Feedback", fields: [{ key: "name", label: "Name", type: "text", required: false }], targetType: "none" };

  it("a form inside a column offers no Submit and says where it works; a form of its own does", async () => {
    mountDoc(
      doc(
        island("form-top", "form", null, formProps),
        {
          type: "columnList",
          attrs: { blockId: "cols", props: { ratio: "1:1" } },
          content: [
            { type: "column", content: [{ type: "island", attrs: { blockType: "form", content: null, props: formProps } }] },
            { type: "column", content: [{ type: "paragraph" }] },
          ],
        },
      ),
      { editable: false },
    );
    await waitFor(() => expect(screen.getAllByText("Feedback")).toHaveLength(2));
    expect(screen.getAllByRole("button", { name: "Submit" })).toHaveLength(1);
    expect(screen.getByText("This form works when it is a block of its own.")).toBeInTheDocument();
  });

  it("an island that failed to render tries again when its attributes change", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const actual = vi.mocked(EmbedBlock).getMockImplementation();
    if (actual === undefined) throw new Error("no EmbedBlock implementation");
    vi.mocked(EmbedBlock).mockImplementation((props) => {
      if (props.block.props.sourceType === "boom") throw new Error("boom");
      return actual(props);
    });
    try {
      const { editor } = mountDoc(doc(island("e1", "embed", null, { sourceType: "boom" })));
      expect(await screen.findByText("This embed block could not be shown.")).toBeInTheDocument();
      editor.view.dispatch(editor.state.tr.setNodeAttribute(islandPos(editor, "e1"), "props", {}));
      expect(await screen.findByRole("button", { name: "Configure" })).toBeInTheDocument();
      expect(screen.queryByText("This embed block could not be shown.")).not.toBeInTheDocument();
    } finally {
      vi.mocked(EmbedBlock).mockImplementation(actual);
      quiet.mockRestore();
    }
  });
});

