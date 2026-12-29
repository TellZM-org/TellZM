/**
 * T022 — the web's page document extensions.
 *
 * - The schema the web builds is exactly the API's (`pageDocSchema`): same
 *   nodes, marks, attributes and defaults. If they drifted, live editing would
 *   corrupt pages: the projection resets every page holding the difference.
 * - Every top-level node carries `data-block-id` on its outer element.
 * - Opening a document writes nothing: mounting every block type produces no
 *   document-changing transaction, other than ids for nodes that have none.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, waitFor } from "@testing-library/react";
import { getSchema } from "@tiptap/core";
import type { Extensions } from "@tiptap/core";
import type { Schema } from "@tiptap/pm/model";
import { AttrStep } from "@tiptap/pm/transform";
import { ISLAND_BLOCK_TYPES, TEXT_BLOCK_TYPES, TOP_LEVEL_NODE_NAMES, blocksToDoc, pageDocExtensions, pageDocSchema } from "@axon/page-doc";
import type { DocNode, StoredBlock } from "@axon/page-doc";
import { newBlockId, webPageDocExtensions } from "../extensions";
import { blockIdPlugin } from "../blockIdPlugin";
import { destroyMounted, doc, mountDoc } from "./harness";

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

afterEach(() => {
  cleanup();
  destroyMounted();
});

// ─── Schema ──────────────────────────────────────────────────────────────────

/** Everything about a spec that is data: functions (parse and render hooks) are left out. */
function specData(spec: object): unknown {
  return JSON.parse(JSON.stringify(spec, (_key, value: unknown) => (typeof value === "function" ? undefined : value)));
}

/** Each attribute's name, whether it has a default, and the default an instance actually gets. */
function attrsOf(spec: Record<string, { default?: unknown }> | undefined, defaults: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(spec ?? {}).map(([name, attr]) => [name, { hasDefault: Object.prototype.hasOwnProperty.call(attr, "default"), default: defaults[name] }]),
  );
}

function describeSchema(schema: Schema) {
  return {
    topNode: schema.topNodeType.name,
    nodes: Object.entries(schema.nodes).map(([name, type]) => ({
      name,
      attrs: attrsOf(type.spec.attrs, name === "text" ? {} : type.create().attrs),
      spec: specData(type.spec),
    })),
    marks: Object.entries(schema.marks).map(([name, type]) => ({ name, attrs: attrsOf(type.spec.attrs, type.create().attrs), spec: specData(type.spec) })),
  };
}

const viewOptions = { pageId: "page-1", workspaceId: "ws-1", editable: true };

describe("webPageDocExtensions", () => {
  it("builds exactly the package's schema: nodes, marks, attributes and defaults", () => {
    const web = describeSchema(getSchema(webPageDocExtensions(viewOptions)));
    const api = describeSchema(pageDocSchema);
    expect(web.nodes.map((n) => n.name)).toEqual(api.nodes.map((n) => n.name));
    expect(web.marks.map((m) => m.name)).toEqual(api.marks.map((m) => m.name));
    expect(web).toEqual(api);
  });

  it("builds the same schema read-only and with the id plugin added", () => {
    const api = describeSchema(pageDocSchema);
    expect(describeSchema(getSchema(webPageDocExtensions({ ...viewOptions, editable: false })))).toEqual(api);
    expect(describeSchema(getSchema([...webPageDocExtensions(viewOptions), blockIdPlugin]))).toEqual(api);
  });

  it("adds node views to callout, columns, equation, image, island and toggle and redefines nothing else", () => {
    const withViews = (extensions: Extensions): string[] =>
      extensions
        .filter((extension) => extension.type === "node" && extension.config.addNodeView)
        .map((extension) => extension.name)
        .sort();
    const added = withViews(webPageDocExtensions(viewOptions)).filter((name) => !withViews(pageDocExtensions()).includes(name));
    expect(added).toEqual(["callout", "columnList", "equation", "image", "island", "toggle"]);
    // Same extensions, in the same order, under the same names.
    expect(webPageDocExtensions(viewOptions).map((e) => `${e.type}:${e.name}`)).toEqual(pageDocExtensions().map((e) => `${e.type}:${e.name}`));
  });
});

describe("newBlockId", () => {
  it("is b_ followed by 24 lowercase hex characters from crypto.getRandomValues", () => {
    const spy = vi.spyOn(globalThis.crypto, "getRandomValues");
    const ids = Array.from({ length: 50 }, () => newBlockId());
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    for (const id of ids) expect(id).toMatch(/^b_[0-9a-f]{24}$/);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

// ─── Every block type ────────────────────────────────────────────────────────

const embedProps = { sourceType: "base_table", sourceId: "tbl-1", viewConfig: { layout: "table" } };

/** One stored row of every block type, in shapes rows are stored in today. */
const EVERY_BLOCK: StoredBlock[] = [
  { id: "t-paragraph", type: "paragraph", content: "Hello **world**", props: {} },
  { id: "t-heading", type: "heading", content: "Title", props: { level: 2 } },
  { id: "t-bullet", type: "bulletListItem", content: "item", props: {} },
  { id: "t-numbered", type: "numberedListItem", content: "first", props: {} },
  { id: "t-check", type: "checkListItem", content: "todo", props: { checked: true } },
  { id: "t-quote", type: "quote", content: "quoted", props: {} },
  { id: "t-callout", type: "callout", content: "note", props: { icon: "⚠️", color: "yellow" } },
  { id: "t-code", type: "codeBlock", content: "const x = 1;", props: { language: "ts" } },
  { id: "t-divider", type: "divider", content: null, props: {} },
  {
    id: "t-toggle",
    type: "toggle",
    content: { text: "More", blocks: [{ type: "paragraph", content: "inside" }, { type: "embed", content: {}, props: embedProps }] },
    props: {},
  },
  {
    id: "t-columns",
    type: "columnList",
    content: {
      columns: [
        { blocks: [{ type: "paragraph", content: "left" }, { type: "button", content: {}, props: { label: "Nested" } }] },
        { blocks: [{ type: "paragraph", content: "right" }] },
      ],
    },
    props: { ratio: "2:1" },
  },
  { id: "t-table", type: "table", content: { rows: [["A", "B"], ["1", "2"]] }, props: {} },
  { id: "t-image", type: "image", content: null, props: { url: "https://example.com/a.png", alt: "A picture" } },
  { id: "t-equation", type: "equation", content: "E = mc^2", props: {} },
  { id: "i-embed", type: "embed", content: {}, props: embedProps },
  { id: "i-button", type: "button", content: {}, props: { label: "Run", actions: [] } },
  {
    id: "i-form",
    type: "form",
    content: {},
    props: { fields: [], targetType: "base_table", targetId: "", fieldMappings: [], notifyOwner: false, submitLabel: "Send", successMessage: "Thanks" },
  },
  { id: "i-progress", type: "progress", content: { phases: [{ name: "Plan", status: "done" }, { name: "Build", status: "in_progress" }] }, props: {} },
  { id: "i-guidance", type: "guidance", content: { purpose: "Why", steps: "How" }, props: {} },
  { id: "i-scorecard", type: "scorecard", content: { items: [{ name: "Fit", weight: 2, score: 3 }] }, props: {} },
  { id: "i-gate", type: "gate", content: { title: "Ready?", items: [{ text: "Checked", checked: false }] }, props: {} },
  { id: "i-whiteboard", type: "whiteboard", content: {}, props: { whiteboardId: "wb-1" } },
  { id: "i-whiteboard-embed", type: "whiteboard_embed", content: {}, props: { whiteboardId: "wb-2" } },
  { id: "i-diagram", type: "diagram", content: {}, props: { whiteboardId: "wb-3" } },
  { id: "i-diagram-embed", type: "diagram_embed", content: {}, props: { whiteboardId: "wb-4" } },
  { id: "i-formula", type: "formula", content: {}, props: { formulaId: "f-1", bindings: { name: "x" } } },
  { id: "i-toc", type: "tableOfContents", content: {}, props: {} },
  { id: "i-video", type: "video", content: { url: "https://example.com/v.mp4" }, props: {} },
  { id: "i-file", type: "file", content: { url: "https://example.com/f.pdf" }, props: {} },
  { id: "i-bookmark", type: "bookmark", content: { url: "https://example.com" }, props: {} },
  { id: "i-page-mention", type: "pageMention", content: { text: "Other page" }, props: {} },
  { id: "i-task-mention", type: "taskMention", content: { text: "A task" }, props: {} },
  { id: "i-synced", type: "synced_ref", content: {}, props: embedProps },
  { id: "i-column", type: "column", content: { columns: [{ blocks: [{ type: "paragraph", content: "old" }] }] }, props: {} },
];

async function islandsLoaded(container: HTMLElement): Promise<void> {
  await waitFor(() => {
    expect(container.querySelector("[data-island-loading]")).toBeNull();
    expect(container.querySelectorAll("[data-island]").length).toBeGreaterThan(0);
  }, { timeout: 60_000 });
  // Let effects that run after the islands' first paint settle.
  await new Promise((resolve) => setTimeout(resolve, 50));
}

// The first document loads the code of every island, which takes long on a busy machine.
describe("a document holding every block type", { timeout: 90_000 }, () => {
  it("covers every text and island block type", () => {
    const types = new Set(EVERY_BLOCK.map((b) => b.type));
    for (const type of [...TEXT_BLOCK_TYPES, ...ISLAND_BLOCK_TYPES]) expect(types.has(type)).toBe(true);
  });

  it("puts data-block-id on the outer element of every top-level node", async () => {
    const content = blocksToDoc(EVERY_BLOCK);
    const { editor, container } = mountDoc(content);
    await islandsLoaded(container);

    const names = new Set<string>();
    editor.state.doc.forEach((node) => {
      names.add(node.type.name);
      const id = node.attrs.blockId as string;
      const element = container.querySelector(`[data-block-id="${id}"]`);
      expect(element, `${node.type.name} ${id}`).not.toBeNull();
      expect(element?.parentElement).toBe(editor.view.dom);
    });
    expect([...names].sort()).toEqual([...TOP_LEVEL_NODE_NAMES].sort());
    expect(editor.view.dom.children).toHaveLength(EVERY_BLOCK.length);
  });

  it("produces no document-changing transaction when it is opened", async () => {
    const content = blocksToDoc(EVERY_BLOCK);
    const { editor, transactions, container } = mountDoc(content);
    await islandsLoaded(container);

    expect(transactions.filter((tr) => tr.docChanged)).toEqual([]);
    expect(editor.getJSON()).toEqual(pageDocSchema.nodeFromJSON(content).toJSON());
  });

  it("produces no document-changing transaction when it is opened read-only", async () => {
    const content = blocksToDoc(EVERY_BLOCK);
    const { transactions, container } = mountDoc(content, { editable: false });
    await islandsLoaded(container);
    expect(transactions.filter((tr) => tr.docChanged)).toEqual([]);
  });

  it("only gives ids to the nodes that have none", async () => {
    const content = blocksToDoc(EVERY_BLOCK);
    const withoutIds = new Set(["t-callout", "i-embed"]);
    const stripped: DocNode[] = content.content.map((node) =>
      withoutIds.has(String(node.attrs?.blockId)) ? { ...node, attrs: { ...node.attrs, blockId: null } } : node,
    );
    const { editor, transactions, container } = mountDoc(doc(...stripped));
    await islandsLoaded(container);

    const changing = transactions.filter((tr) => tr.docChanged);
    expect(changing).toHaveLength(1);
    const steps = changing[0]?.steps ?? [];
    expect(steps).toHaveLength(2);
    for (const step of steps) expect(step instanceof AttrStep ? step.attr : step.constructor.name).toBe("blockId");
    // Apart from the two new ids, the document is the one that was opened.
    const after = editor.getJSON();
    const opened = pageDocSchema.nodeFromJSON(doc(...stripped)).toJSON() as { content: DocNode[] };
    after.content?.forEach((node, index) => {
      const before = opened.content[index];
      expect({ ...node, attrs: { ...node.attrs, blockId: null } }).toEqual({ ...before, attrs: { ...before?.attrs, blockId: null } });
    });
  });
});
