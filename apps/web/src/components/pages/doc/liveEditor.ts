/**
 * The parts of the page editor that only the live mode has (spec 079, T042):
 * the binding to the shared document, the others' cursors, and this person's
 * `at` (the block their selection is in) for the server's notices.
 *
 * `trackPosition` keeps a place in the document across changes: in live mode
 * through a Yjs relative position, because y-prosemirror applies each change
 * from the shared document by replacing the whole page (a mapped position does
 * not survive it, trap 6); in REST mode the place is mapped through each change.
 */
import { Extension } from "@tiptap/core";
import type { Editor } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCursor from "@tiptap/extension-collaboration-cursor";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorState } from "@tiptap/pm/state";
import type { Transaction } from "@tiptap/pm/state";
import { absolutePositionToRelativePosition, relativePositionToAbsolutePosition, ySyncPluginKey } from "y-prosemirror";
import * as Y from "yjs";
import { Y_FRAGMENT } from "@axon/page-doc";
import type { PageLiveProvider } from "./PageLiveProvider";
import { presenceColor } from "./presenceColor";
import { LiveWriteGuard } from "./liveWriteGuard";
import { LiveCaret } from "./liveCaret";

/** The block id of the top-level node holding the selection's head, or null. */
export function cursorBlockOf(state: EditorState): string | null {
  const { doc, selection } = state;
  if (doc.childCount === 0) return null;
  const index = Math.min(doc.resolve(Math.min(selection.head, doc.content.size)).index(0), doc.childCount - 1);
  const id: unknown = doc.child(index).attrs.blockId;
  return typeof id === "string" && id !== "" ? id : null;
}

/** Tells the provider which block this person's selection is in, on every change of the selection or the page. */
function cursorBlock(provider: PageLiveProvider) {
  return Extension.create({
    name: "pageDocCursorBlock",
    addProseMirrorPlugins: () => [
      new Plugin({
        key: new PluginKey("pageDocCursorBlock"),
        view: (view) => {
          provider.setCursorBlock(cursorBlockOf(view.state));
          return {
            update: (updated) => provider.setCursorBlock(cursorBlockOf(updated.state)),
          };
        },
      }),
    ],
  });
}

/** The caret of another person: a thin bar in their colour, with their name above it. */
function renderCursor(user: { id?: unknown; name?: unknown }): HTMLElement {
  // The colour comes from the person's id, never from what their tab sent.
  const color = presenceColor(typeof user.id === "string" ? user.id : "");
  const name = typeof user.name === "string" ? user.name : "";
  const cursor = document.createElement("span");
  cursor.classList.add("collaboration-cursor__caret");
  cursor.style.borderColor = color;
  cursor.setAttribute("aria-hidden", "true");
  const label = document.createElement("span");
  label.classList.add("collaboration-cursor__label");
  label.style.backgroundColor = color;
  label.textContent = name;
  cursor.append(label);
  return cursor;
}

/** The extensions of a live editor: the shared document, the guard of its write path, the caret kept before others' typing, the cursors and `at`. */
export function liveExtensions(provider: PageLiveProvider) {
  const local = provider.awareness.getLocalState();
  const user = local !== null && typeof local["user"] === "object" && local["user"] !== null ? local["user"] : {};
  return [
    Collaboration.configure({ document: provider.doc, field: Y_FRAGMENT }),
    CollaborationCursor.configure({ provider, user, render: renderCursor }),
    cursorBlock(provider),
    LiveWriteGuard,
    LiveCaret,
  ];
}

export type TrackedPosition = {
  /** The place now, or null when what it was in is gone. */
  get(): number | null;
  stop(): void;
};

type Mapping = Parameters<typeof absolutePositionToRelativePosition>[2];

type SyncState = { type: Y.XmlFragment; doc: Y.Doc; binding: { mapping: Mapping } };

function syncStateOf(state: EditorState): SyncState | null {
  const value: unknown = ySyncPluginKey.getState(state);
  if (typeof value !== "object" || value === null) return null;
  const { type, doc, binding } = value as Record<string, unknown>;
  if (!(type instanceof Y.XmlFragment) || !(doc instanceof Y.Doc) || typeof binding !== "object" || binding === null) return null;
  const mapping: unknown = (binding as Record<string, unknown>).mapping;
  if (!(mapping instanceof Map)) return null;
  // The binding's own map from shared types to editor nodes, as y-prosemirror keeps it.
  return { type, doc, binding: { mapping: mapping as Mapping } };
}

/** Keeps `pos` across the changes made after now (see the top of this file). */
export function trackPosition(editor: Editor, pos: number): TrackedPosition {
  const sync = syncStateOf(editor.state);
  if (sync !== null) {
    const relative = absolutePositionToRelativePosition(pos, sync.type, sync.binding.mapping);
    return {
      get: () => {
        if (editor.isDestroyed) return null;
        const now = syncStateOf(editor.state);
        if (now === null) return null;
        const at: unknown = relativePositionToAbsolutePosition(now.doc, now.type, relative, now.binding.mapping);
        return typeof at === "number" && at <= editor.state.doc.content.size ? at : null;
      },
      stop: () => undefined,
    };
  }
  let current: number | null = pos;
  const onTransaction = ({ transaction }: { transaction: Transaction }) => {
    if (current === null || !transaction.docChanged) return;
    const mapped = transaction.mapping.mapResult(current);
    current = mapped.deleted ? null : mapped.pos;
  };
  editor.on("transaction", onTransaction);
  return {
    get: () => (editor.isDestroyed ? null : current),
    stop: () => editor.off("transaction", onTransaction),
  };
}
