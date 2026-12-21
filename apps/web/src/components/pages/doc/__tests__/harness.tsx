/**
 * Mounts the web page document in a real Tiptap editor with React node views,
 * for the tests in this folder. Not a test file itself.
 */
import { render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EditorContent } from "@tiptap/react";
import { Editor } from "@tiptap/core";
import type { Extensions } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import type { DocNode, PageDocJSON } from "@axon/page-doc";
import { webPageDocExtensions } from "../extensions";
import { blockIdPlugin } from "../blockIdPlugin";

export type MountedDoc = {
  editor: Editor;
  /** Every transaction the editor applied after it was built. */
  transactions: Transaction[];
  container: HTMLElement;
};

const mounted: Editor[] = [];

export function mountDoc(
  content: PageDocJSON,
  opts: { editable?: boolean; extensions?: Extensions } = {},
): MountedDoc {
  const editable = opts.editable ?? true;
  const editor = new Editor({
    extensions: [...webPageDocExtensions({ pageId: "page-1", workspaceId: "ws-1", editable }), blockIdPlugin, ...(opts.extensions ?? [])],
    content,
    editable,
  });
  mounted.push(editor);
  const transactions: Transaction[] = [];
  editor.on("transaction", ({ transaction }) => {
    transactions.push(transaction);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const { container } = render(
    <QueryClientProvider client={client}>
      <EditorContent editor={editor} />
    </QueryClientProvider>,
  );
  return { editor, transactions, container };
}

/**
 * jsdom has no layout: ProseMirror's scroll-into-view and its mouse handling
 * ask for rectangles and `elementFromPoint`. Empty answers are enough.
 */
export function stubLayout(): void {
  const rect = { x: 0, y: 0, top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0, toJSON: () => ({}) };
  const rects = Object.assign([], { item: () => null });
  for (const proto of [Element.prototype, Range.prototype]) {
    if (typeof proto.getClientRects !== "function") Object.defineProperty(proto, "getClientRects", { value: () => rects, configurable: true });
    if (typeof proto.getBoundingClientRect !== "function") Object.defineProperty(proto, "getBoundingClientRect", { value: () => rect, configurable: true });
  }
  // Text nodes have no getClientRects in jsdom; ProseMirror calls it on the node it scrolls to.
  if (typeof (Text.prototype as { getClientRects?: unknown }).getClientRects !== "function") {
    Object.defineProperty(Text.prototype, "getClientRects", { value: () => rects, configurable: true });
  }
  if (typeof document.elementFromPoint !== "function") Object.defineProperty(document, "elementFromPoint", { value: () => null, configurable: true });
}

export function destroyMounted(): void {
  while (mounted.length > 0) mounted.pop()?.destroy();
}

export function doc(...content: DocNode[]): PageDocJSON {
  return { type: "doc", content };
}

export function island(id: string | null, blockType: string, content: unknown, props: unknown): DocNode {
  return { type: "island", attrs: { blockId: id, blockType, content, props } };
}

export function paragraph(id: string | null, text?: string): DocNode {
  const node: DocNode = { type: "paragraph", attrs: { blockId: id } };
  if (text !== undefined) node.content = [{ type: "text", text }];
  return node;
}

/** The first top-level node with this block id. */
export function topNode(editor: Editor, id: string): PMNode {
  const { doc: current } = editor.state;
  for (let i = 0; i < current.childCount; i++) {
    const node = current.child(i);
    if (node.attrs.blockId === id) return node;
  }
  throw new Error(`no top-level node ${id}`);
}
