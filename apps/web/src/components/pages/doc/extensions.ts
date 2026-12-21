import { createElement } from "react";
import type { ComponentType } from "react";
import type { AnyExtension, Editor, Extensions, NodeViewProps } from "@tiptap/core";
import { ReactNodeViewRenderer } from "@tiptap/react";
import {
  CalloutNode,
  ColumnListNode,
  EquationNode,
  ImageNode,
  IslandNode,
  ToggleNode,
  pageDocExtensions,
} from "@axon/page-doc";
import { NodeSelection } from "@tiptap/pm/state";
import { IslandView, islandStopEvent } from "./IslandView";
import { toggleArrowDown, toggleArrowRight, toggleBackspace, toggleEnter, toggleOpenPlugin } from "./toggleKeymap";
import { CalloutView, ColumnListView, EquationView, ImageView, ToggleView } from "./NodeViews";
import { commandsOutsideShortTables, isTableEditing, leaveShortTablesAlone } from "./tableRepairLimit";
import type { PageDocNodeViewProps, PageDocViewOptions } from "./view-support";

/**
 * The page document's extensions in the browser: the package's
 * `pageDocExtensions()` with React node views added to the nodes that have
 * one. The schema is built once, in `@axon/page-doc`; this file only extends
 * the package's named node exports with `addNodeView` and redefines no node,
 * mark, attribute or default (a test compares the two schemas). Unsafe link
 * targets are removed by the conversion into storage, not here (R-A9).
 *
 * Every top-level node view puts `data-block-id` (and `dir`) on its outer
 * element; nodes without a view get them from the schema's `renderHTML`.
 */

export type { PageDocViewOptions } from "./view-support";

/** A new block id: `b_` and 24 lowercase hex characters from `crypto.getRandomValues`. */
export function newBlockId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return `b_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** `data-block-id` and `dir` for the element that wraps a React node view, read from the node's rendered attributes. */
function outerAttributes({ HTMLAttributes }: { HTMLAttributes: Record<string, unknown> }): Record<string, string> {
  const attributes: Record<string, string> = {};
  const id = HTMLAttributes["data-block-id"];
  if (typeof id === "string" && id !== "") attributes["data-block-id"] = id;
  const dir = HTMLAttributes.dir;
  if (typeof dir === "string") attributes.dir = dir;
  return attributes;
}

function viewRenderer(
  View: ComponentType<PageDocNodeViewProps>,
  options: PageDocViewOptions,
  stopEvent?: (props: { event: Event }) => boolean,
) {
  const Bound = ({ node, editor, getPos, selected, updateAttributes, decorations }: NodeViewProps) =>
    createElement(View, { node, editor, getPos, selected, updateAttributes, decorations, options });
  Bound.displayName = View.name;
  return ReactNodeViewRenderer(Bound, stopEvent === undefined ? { attrs: outerAttributes } : { attrs: outerAttributes, stopEvent });
}

/** Focusable things inside an island's content, in the order Tab would reach them. */
const ISLAND_FOCUSABLE = 'input, textarea, select, button, a[href], iframe, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

/**
 * Enter on a selected island moves the keyboard into it: its first focusable
 * control, else the island's content itself. Escape there leads back out
 * (`IslandView`). The document is not changed.
 */
function enterIsland(editor: Editor): boolean {
  const { selection } = editor.state;
  if (!(selection instanceof NodeSelection) || selection.node.type.name !== "island") return false;
  const dom = editor.view.nodeDOM(selection.from);
  if (!(dom instanceof HTMLElement)) return false;
  const content = dom.querySelector<HTMLElement>("[data-island-content]");
  if (content === null) return false;
  const target = content.querySelector<HTMLElement>(ISLAND_FOCUSABLE) ?? content;
  target.focus({ preventScroll: true });
  return true;
}

export function webPageDocExtensions(opts: PageDocViewOptions): Extensions {
  const options: PageDocViewOptions = { pageId: opts.pageId, workspaceId: opts.workspaceId, editable: opts.editable, saved: opts.saved };
  const views = new Map<AnyExtension, AnyExtension>([
    [CalloutNode, CalloutNode.extend({ addNodeView: () => viewRenderer(CalloutView, options) })],
    [
      ToggleNode,
      // Open or closed is plugin state (toggleKeymap.ts), so the keys can open a toggle and never write it.
      ToggleNode.extend({
        addNodeView: () => viewRenderer(ToggleView, options),
        addProseMirrorPlugins: () => [toggleOpenPlugin()],
        addKeyboardShortcuts: () => ({
          Enter: ({ editor }) => toggleEnter(editor.state, editor.view.dispatch),
          ArrowDown: ({ editor }) => toggleArrowDown(editor.state, editor.view.dispatch),
          ArrowRight: ({ editor }) => toggleArrowRight(editor.state, editor.view.dispatch),
          Backspace: ({ editor }) => toggleBackspace(editor.state, editor.view.dispatch),
        }),
      }),
    ],
    [ColumnListNode, ColumnListNode.extend({ addNodeView: () => viewRenderer(ColumnListView, options) })],
    [ImageNode, ImageNode.extend({ addNodeView: () => viewRenderer(ImageView, options) })],
    [EquationNode, EquationNode.extend({ addNodeView: () => viewRenderer(EquationView, options) })],
    [
      IslandNode,
      IslandNode.extend({
        addNodeView: () => viewRenderer(IslandView, options, islandStopEvent),
        addKeyboardShortcuts: () => ({ Enter: ({ editor }) => enterIsland(editor) }),
      }),
    ],
  ]);
  const extensions = pageDocExtensions();
  const missing = [...views.keys()].filter((node) => !extensions.includes(node));
  if (missing.length > 0) throw new Error(`page document nodes not found: ${missing.map((node) => node.name).join(", ")}`);
  return extensions.map((extension) => {
    // The drop line is `blockDrop.ts`'s: StarterKit's drop cursor would show places a block drop does not use.
    if (extension.name === "starterKit") return extension.configure({ dropcursor: false });
    // The table extension keeps out of a table the page format leaves short (fix rounds 3 and 4, R2-5 and N5).
    if (extension.name === "table") {
      return extension.extend({
        addProseMirrorPlugins() {
          return (this.parent?.() ?? []).map((plugin) => (isTableEditing(plugin) ? leaveShortTablesAlone(plugin) : plugin));
        },
        addCommands() {
          return commandsOutsideShortTables(this.parent?.() ?? {});
        },
      });
    }
    return views.get(extension) ?? extension;
  });
}
