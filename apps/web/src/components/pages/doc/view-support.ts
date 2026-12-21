"use client";

import { useCallback, useSyncExternalStore } from "react";
import type { Editor, NodeViewProps } from "@tiptap/core";

/**
 * What the server holds for each top-level island (spec 079 T095): islands
 * served from their stored row (an embed's data, a button's actions, an inline
 * form's submissions) wait while their settings differ from it.
 */
export type SavedIslandStore = {
  isSaved(blockId: string, content: unknown, props: unknown): boolean;
  subscribe(listener: () => void): () => void;
  getVersion(): number;
};

/** What the page's node views need to know about the page they are on. */
export type PageDocViewOptions = { pageId: string; workspaceId: string; editable: boolean; saved?: SavedIslandStore };

/** The props a page document node view uses: Tiptap's node view props and the page's options. */
export type PageDocNodeViewProps = Pick<NodeViewProps, "node" | "editor" | "getPos" | "selected" | "updateAttributes"> &
  Partial<Pick<NodeViewProps, "decorations">> & {
  options: PageDocViewOptions;
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether the node view may offer controls that change the document: the page
 * allows editing (`options.editable`) and the editor is editable right now. A
 * later `editor.setEditable(false)` (access lost while the page is open) hides
 * the controls at once: Tiptap emits `update` when it changes.
 */
export function useNodeViewEditable(editor: Editor, options: PageDocViewOptions): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      editor.on("update", onChange);
      return () => {
        editor.off("update", onChange);
      };
    },
    [editor],
  );
  const editorEditable = useSyncExternalStore(
    subscribe,
    () => editor.isEditable,
    () => false,
  );
  return options.editable && editorEditable;
}

/** True when the node view's node is a top-level node of the page (a row of its own). */
export function isTopLevel(editor: Editor, getPos: () => number | undefined): boolean {
  const pos = getPos();
  if (typeof pos !== "number") return false;
  try {
    return editor.state.doc.resolve(pos).depth === 0;
  } catch {
    return false;
  }
}

/** A node's `blockId` attribute when it is a usable id, else `undefined`. */
export function blockIdAttr(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}
