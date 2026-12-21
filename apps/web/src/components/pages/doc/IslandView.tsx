"use client";

/**
 * An island block (embed, button, form, whiteboard, ...) inside the page document.
 *
 * The `island` node carries the row's `type`, `content` and `props` as the
 * attributes `blockType`, `content` and `props`. This view renders today's
 * component for `blockType` (the same choice the old `BlockRenderer.tsx` made), hands it a
 * block built from those attributes, and writes the component's changes back
 * with `updateAttributes`: only the attribute that changed, and only when the
 * component reports a change (a user action). It writes nothing on mount or on
 * render, so opening a page never edits it.
 *
 * `id` is the node's `blockId` for a top-level island; an island nested in a
 * column or a toggle has no row of its own and gets `id: undefined`.
 *
 * The island keeps its own clicks and keys (`islandStopEvent`): a click inside
 * its content moves the keyboard into the island and is never seen by the
 * editor, so typing there cannot replace or delete the block. A click on the
 * frame around it selects it, so it can still be moved and deleted from the
 * keyboard; Escape inside the island gives the keyboard back to the editor
 * with the island selected.
 */
import { Component, Suspense, lazy, useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ErrorInfo, KeyboardEvent, MouseEvent, ReactNode } from "react";
import { NodeViewWrapper } from "@tiptap/react";
import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import type { FormBlockProps } from "@axon/shared-types";
import { OPAQUE_BLOCK_TYPE, deepEqual, nodeToBlock } from "@axon/page-doc";
import type { CanonicalBlock, DocNode } from "@axon/page-doc";
import { blockIdAttr, isRecord, isTopLevel, useNodeViewEditable } from "./view-support";
import type { PageDocNodeViewProps, SavedIslandStore } from "./view-support";

const EmbedBlock = lazy(() => import("../blocks/EmbedBlock").then((m) => ({ default: m.EmbedBlock })));
const ButtonBlock = lazy(() => import("../blocks/ButtonBlock").then((m) => ({ default: m.ButtonBlock })));
const TOCBlock = lazy(() => import("../blocks/TOCBlock").then((m) => ({ default: m.TOCBlock })));
const ColumnListBlock = lazy(() => import("../blocks/ColumnListBlock").then((m) => ({ default: m.ColumnListBlock })));
const FormBlock = lazy(() => import("../blocks/FormBlock"));
const ProgressBlock = lazy(() => import("../blocks/ProgressBlock").then((m) => ({ default: m.ProgressBlock })));
const GuidanceBlock = lazy(() => import("../blocks/GuidanceBlock").then((m) => ({ default: m.GuidanceBlock })));
const ScorecardBlock = lazy(() => import("../blocks/ScorecardBlock").then((m) => ({ default: m.ScorecardBlock })));
const GateBlock = lazy(() => import("../blocks/GateBlock").then((m) => ({ default: m.GateBlock })));
const WhiteboardBlock = lazy(() => import("../blocks/WhiteboardBlock").then((m) => ({ default: m.WhiteboardBlock })));
const WhiteboardEmbedBlock = lazy(() => import("../blocks/WhiteboardEmbedBlock").then((m) => ({ default: m.WhiteboardEmbedBlock })));
const DiagramEmbedBlock = lazy(() => import("../blocks/DiagramEmbedBlock").then((m) => ({ default: m.DiagramEmbedBlock })));
const FormulaInputs = lazy(() => import("../../formula/FormulaInputs").then((m) => ({ default: m.FormulaInputs })));
const FormulaBlock = lazy(() => import("../../formula/FormulaBlock").then((m) => ({ default: m.FormulaBlock })));
const FormulaChooser = lazy(() => import("../../formula/FormulaChooser").then((m) => ({ default: m.FormulaChooser })));

/** The block an island component receives. */
export type IslandBlock = {
  id: string | undefined;
  type: string;
  content: unknown;
  props: Record<string, unknown>;
  direction: string;
  pageId: string;
};

const CHIP_LABELS: ReadonlyMap<string, string> = new Map([
  ["video", "Video"],
  ["file", "File"],
  ["bookmark", "Bookmark"],
  ["pageMention", "Page"],
  ["taskMention", "Task"],
]);

const NOTICE = "text-xs text-text-muted italic py-2";

/** What an opaque row, or an island of a type this editor does not know, shows: read-only, no settings. */
const KEPT_BLOCK_TEXT = "This block can't be shown here. Its content is kept.";

function KeptBlockPlaceholder({ blockType }: { blockType: string }) {
  return (
    <div data-kept-block={blockType} className="px-3 py-2 rounded-lg border border-dashed border-border text-xs text-text-muted">
      {KEPT_BLOCK_TEXT}
    </div>
  );
}

/**
 * Keeps one broken island from taking the whole page down with it. It tries
 * again when the island's attributes change (`resetKey`): a fix by a
 * collaborator, an undo or new settings may let the block render.
 */
class IslandErrorBoundary extends Component<{ blockType: string; resetKey: unknown; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidUpdate(previous: { resetKey: unknown }): void {
    if (this.state.failed && previous.resetKey !== this.props.resetKey) this.setState({ failed: false });
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`island ${this.props.blockType} failed to render`, error, info.componentStack);
  }

  render(): ReactNode {
    if (this.state.failed) return <div className={NOTICE}>This {this.props.blockType} block could not be shown.</div>;
    return this.props.children;
  }
}

function chipText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!isRecord(content)) return "";
  if (typeof content.text === "string") return content.text;
  if (typeof content.url === "string") return content.url;
  return "";
}

function whiteboardIdOf(props: Record<string, unknown>): string | undefined {
  return typeof props.whiteboardId === "string" && props.whiteboardId !== "" ? props.whiteboardId : undefined;
}

/** The top-level headings of the document as stored blocks, for the table of contents. */
function headingBlocks(doc: PMNode): CanonicalBlock[] {
  const blocks: CanonicalBlock[] = [];
  doc.forEach((node) => {
    if (node.type.name !== "heading" || blockIdAttr(node.attrs.blockId) === undefined) return;
    const json: DocNode = node.toJSON();
    try {
      blocks.push(nodeToBlock(json));
    } catch {
      // A heading that cannot be stored is not listed.
    }
  });
  return blocks;
}

/** The table of contents follows the document: it re-reads the headings whenever the document changes. */
function TableOfContentsIsland({ editor, block, readOnly }: { editor: Editor; block: IslandBlock; readOnly: boolean }) {
  const cache = useRef<{ doc: PMNode; blocks: CanonicalBlock[] } | null>(null);
  const subscribe = useCallback(
    (onChange: () => void) => {
      editor.on("update", onChange);
      return () => {
        editor.off("update", onChange);
      };
    },
    [editor],
  );
  const getHeadings = useCallback(() => {
    const { doc } = editor.state;
    if (cache.current?.doc !== doc) cache.current = { doc, blocks: headingBlocks(doc) };
    return cache.current.blocks;
  }, [editor]);
  const headings = useSyncExternalStore(subscribe, getHeadings, getHeadings);
  return <TOCBlock block={block} readOnly={readOnly} onUpdate={() => {}} allBlocks={headings} />;
}

/** Island types the server serves from their stored row: they wait for the save that holds their settings (T095). */
const SERVED_FROM_ROW: ReadonlySet<string> = new Set(["embed", "synced_ref", "button", "form"]);

const NO_STORE = { subscribe: () => () => {}, getVersion: () => 0 };

/**
 * Whether the island's settings differ from what the server last stored for
 * it. Without a store (no saving here), or for an island without a row of its
 * own, nothing is waited for.
 */
function useUnsaved(saved: SavedIslandStore | undefined, blockType: string, id: string | undefined, content: unknown, props: unknown): boolean {
  const store = saved ?? NO_STORE;
  // Re-render when a save answers; the comparison itself is cheap.
  useSyncExternalStore(store.subscribe, store.getVersion, store.getVersion);
  if (saved === undefined || id === undefined || !SERVED_FROM_ROW.has(blockType)) return false;
  return !saved.isSaved(id, content, props);
}

function FormulaIslandSlot({
  block,
  workspaceId,
  readOnly,
  onUpdate,
}: {
  block: IslandBlock;
  workspaceId: string;
  readOnly: boolean;
  onUpdate: (content: unknown, props?: Record<string, unknown>) => void;
}) {
  const formulaId = typeof block.props.formulaId === "string" ? block.props.formulaId : "";
  const bindings = isRecord(block.props.bindings) ? block.props.bindings : undefined;
  const [chooserOpen, setChooserOpen] = useState(false);

  if (formulaId) {
    return (
      <div className="space-y-2">
        <FormulaBlock formulaId={formulaId} bindings={bindings} workspaceId={workspaceId} />
        {!readOnly && (
          <FormulaInputs
            formulaId={formulaId}
            values={bindings ?? {}}
            onChange={(next) => onUpdate(block.content, { ...block.props, formulaId, bindings: next })}
          />
        )}
      </div>
    );
  }

  if (readOnly) {
    return <div className={NOTICE}>Formula not selected</div>;
  }

  return (
    <>
      <div className={`${NOTICE} flex flex-col gap-2 items-start`}>
        <span>Formula not selected</span>
        <button
          type="button"
          className="text-xs px-2 py-1 rounded-md border border-border bg-surface hover:bg-surface-2 text-text"
          onClick={() => setChooserOpen(true)}
        >
          Choose formula…
        </button>
      </div>
      {chooserOpen && (
        <Suspense fallback={null}>
          <FormulaChooser
            workspaceId={workspaceId}
            open
            onClose={() => setChooserOpen(false)}
            onSelect={(id) => onUpdate(block.content, { ...block.props, formulaId: id })}
          />
        </Suspense>
      )}
    </>
  );
}

function islandContent(
  editor: Editor,
  block: IslandBlock,
  readOnly: boolean,
  workspaceId: string,
  onUpdate: (content: unknown, props?: Record<string, unknown>) => void,
  unsaved: boolean,
): ReactNode {
  const blockProps = { block, readOnly, onUpdate };
  switch (block.type) {
    // A stored row the document cannot hold: the node carries only the row's id.
    case OPAQUE_BLOCK_TYPE:
      return <KeptBlockPlaceholder blockType={block.type} />;
    case "embed":
    case "synced_ref":
      return <EmbedBlock {...blockProps} unsaved={unsaved} />;
    case "button":
      return <ButtonBlock {...blockProps} unsaved={unsaved} />;
    case "tableOfContents":
      return <TableOfContentsIsland editor={editor} block={block} readOnly={readOnly} />;
    case "column":
      return <ColumnListBlock {...blockProps} />;
    case "form": {
      // Stored form props are whatever the form editor wrote; FormBlock reads each one with a fallback.
      const formProps = block.props as FormBlockProps & { formId?: string };
      return (
        <FormBlock
          blockId={block.id ?? ""}
          pageId={block.pageId}
          props={formProps}
          onPropsChange={(changed) => onUpdate(block.content, { ...block.props, ...changed })}
          isEditor={!readOnly}
          nested={block.id === undefined}
          unsaved={unsaved}
        />
      );
    }
    case "progress":
      return <ProgressBlock {...blockProps} />;
    case "guidance":
      return <GuidanceBlock {...blockProps} />;
    case "scorecard":
      return <ScorecardBlock {...blockProps} />;
    case "gate":
      return <GateBlock {...blockProps} />;
    case "whiteboard": {
      const id = whiteboardIdOf(block.props);
      return id ? <WhiteboardBlock whiteboardId={id} /> : <div className={NOTICE}>Whiteboard not initialized</div>;
    }
    case "whiteboard_embed": {
      const id = whiteboardIdOf(block.props);
      return id ? <WhiteboardEmbedBlock whiteboardId={id} /> : <div className={NOTICE}>Embed not initialized</div>;
    }
    case "diagram": {
      // Legacy block type: diagrams are no longer anchored to pages; shown view-only.
      const id = whiteboardIdOf(block.props);
      return id ? <DiagramEmbedBlock whiteboardId={id} /> : <div className={NOTICE}>Diagram not initialized</div>;
    }
    case "diagram_embed": {
      const id = whiteboardIdOf(block.props);
      return id ? <DiagramEmbedBlock whiteboardId={id} /> : <div className={NOTICE}>Pick a diagram from the chooser to embed</div>;
    }
    case "formula":
      return (
        <FormulaIslandSlot block={block} workspaceId={workspaceId} readOnly={readOnly} onUpdate={onUpdate} />
      );
    default: {
      const label = CHIP_LABELS.get(block.type);
      // Any island type this editor does not know is shown like an opaque row and never written.
      if (label === undefined) return <KeptBlockPlaceholder blockType={block.type} />;
      const text = chipText(block.content);
      return (
        <div className="flex items-center gap-2 px-3 py-2 bg-surface-2 border border-border rounded-lg text-sm text-text">
          <span className="text-xs text-text-muted uppercase font-medium">{label}</span>
          {text && <span className="truncate">{text}</span>}
        </div>
      );
    }
  }
}

/** The part of an island that is the component itself (`data-island-content`); the rest of the view is its frame. */
const ISLAND_CONTENT = "data-island-content";

/** The element an event happened on (a text node's parent for a text node). */
function eventElement(event: Event): Element | null {
  const { target } = event;
  if (target instanceof Element) return target;
  return target instanceof Node ? target.parentElement : null;
}

/**
 * The island node view's `stopEvent`: true (the editor ignores the event) for
 * every event inside the island's content, except a drag, or the mousedown
 * that starts one, on a `[data-drag-handle]`. Events on the island's frame go
 * to the editor, so a click there selects the island.
 */
export function islandStopEvent({ event }: { event: Event }): boolean {
  const element = eventElement(event);
  if (element === null || element.closest(`[${ISLAND_CONTENT}]`) === null) return false;
  const startsDrag = event.type.startsWith("drag") || event.type === "drop" || event.type === "mousedown";
  if (startsDrag && element.closest("[data-drag-handle]") !== null) return false;
  return true;
}

const FOCUSABLE = 'input, textarea, select, button, a[href], iframe, [tabindex], [contenteditable="true"]';

export function IslandView({ node, editor, getPos, selected, updateAttributes, options }: PageDocNodeViewProps) {
  const editable = useNodeViewEditable(editor, options);
  const attrs = node.attrs;
  const blockType = typeof attrs.blockType === "string" ? attrs.blockType : "";
  const content: unknown = attrs.content;
  const props = useMemo<Record<string, unknown>>(() => (isRecord(attrs.props) ? attrs.props : {}), [attrs.props]);
  const id = isTopLevel(editor, getPos) ? blockIdAttr(attrs.blockId) : undefined;
  const direction = typeof attrs.dir === "string" ? attrs.dir : "auto";

  const unsaved = useUnsaved(options.saved, blockType, id, content, props);

  const block = useMemo<IslandBlock>(
    () => ({ id, type: blockType, content, props, direction, pageId: options.pageId }),
    [id, blockType, content, props, direction, options.pageId],
  );

  const onUpdate = useCallback(
    (nextContent: unknown, nextProps?: Record<string, unknown>) => {
      if (!editable) return;
      const changed: Record<string, unknown> = {};
      if (!deepEqual(nextContent, content)) changed.content = nextContent;
      if (nextProps !== undefined && !deepEqual(nextProps, props)) changed.props = nextProps;
      if (Object.keys(changed).length > 0) updateAttributes(changed);
    },
    [editable, content, props, updateAttributes],
  );

  /** A click inside the content that lands on nothing focusable gives the keyboard to the island itself. */
  const onContentMouseDown = useCallback((event: MouseEvent<HTMLDivElement>) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target !== null && target.closest(FOCUSABLE) === event.currentTarget) event.currentTarget.focus({ preventScroll: true });
  }, []);

  /** Escape the component did not handle: back to the editor, with the island selected. */
  const onContentKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const pos = getPos();
      if (typeof pos !== "number") return;
      event.preventDefault();
      // The island is inside the editor's element, so the editor counts as focused already:
      // leave the island, then focus the editor itself.
      event.currentTarget.blur();
      editor.commands.setNodeSelection(pos);
      editor.view.focus();
    },
    [editor, getPos],
  );

  return (
    <NodeViewWrapper
      data-island=""
      data-block-type={blockType}
      contentEditable={false}
      className={`my-1 rounded-lg p-1 ${selected ? "ring-2 ring-accent/40" : "hover:ring-1 hover:ring-border"}`}
    >
      <div data-island-content="" tabIndex={-1} onMouseDown={onContentMouseDown} onKeyDown={onContentKeyDown} className="rounded-lg outline-none">
        <IslandErrorBoundary blockType={blockType} resetKey={attrs}>
          <Suspense fallback={<div data-island-loading="" className="h-10 rounded-lg bg-surface-2 animate-pulse" aria-busy="true" />}>
            {islandContent(editor, block, !editable, options.workspaceId, onUpdate, unsaved)}
          </Suspense>
        </IslandErrorBoundary>
      </div>
    </NodeViewWrapper>
  );
}
