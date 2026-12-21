/**
 * Undo and redo of the page editor, in one place (spec 079 T098).
 *
 * REST mode keeps its own history (`RestHistory`): ProseMirror's history
 * plugin, exposed as the editor commands `undo` and `redo` and their keys.
 * Every control (the toolbar, the table controls, the block menu) reaches the
 * history only through those commands and `oneUndoStep`, so Phase 7 replaces
 * this file's history with the collaboration undo manager (whose extension
 * registers commands of the same names) and every control follows.
 *
 * Live mode (Phase 7): the Collaboration extension's undo manager (y-prosemirror)
 * registers `undo` and `redo`; it undoes only this person's changes (it tracks
 * the binding's own origin, never a remote update). `LiveUndoSteps` makes a
 * transaction marked by `oneUndoStep` one step there too: the manager stops
 * capturing before the change reaches the shared document and again after it.
 */
import { Extension } from "@tiptap/core";
import type { Editor } from "@tiptap/core";
import { closeHistory, history, redo, undo } from "@tiptap/pm/history";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { Transaction } from "@tiptap/pm/state";
import { yUndoPluginKey } from "y-prosemirror";
import { UndoManager } from "yjs";

/** Undo and redo of this editor's own changes (REST mode; Phase 7 replaces it with the shared undo of the live document). */
export const RestHistory = Extension.create({
  name: "pageDocHistory",
  addProseMirrorPlugins: () => [history()],
  addCommands: () => ({
    undo:
      () =>
      ({ state, dispatch }) =>
        undo(state, dispatch),
    redo:
      () =>
      ({ state, dispatch }) =>
        redo(state, dispatch),
  }),
  addKeyboardShortcuts() {
    return {
      "Mod-z": () => this.editor.commands.undo(),
      "Shift-Mod-z": () => this.editor.commands.redo(),
      "Mod-y": () => this.editor.commands.redo(),
    };
  },
});

const ONE_STEP = "pageDocOneUndoStep";

/**
 * Marks a control's transaction as an undo step of its own: typing just before
 * it is not undone with it, nor typing just after it (the live mode's undo
 * manager is told through `LiveUndoSteps`).
 */
export function oneUndoStep(tr: Transaction): Transaction {
  return closeHistory(tr).setMeta(ONE_STEP, true);
}

/** Live mode: a transaction marked by `oneUndoStep` is one step of the collaboration undo manager. */
export const LiveUndoSteps = Extension.create({
  name: "pageDocLiveUndoSteps",
  addProseMirrorPlugins: () => [
    new Plugin({
      key: new PluginKey("pageDocLiveUndoSteps"),
      filterTransaction(tr, state) {
        if (tr.getMeta(ONE_STEP) !== true || !tr.docChanged) return true;
        const undoState: unknown = yUndoPluginKey.getState(state);
        const manager = typeof undoState === "object" && undoState !== null && "undoManager" in undoState ? undoState.undoManager : null;
        if (!(manager instanceof UndoManager)) return true;
        // Before: what was typed just now is not part of this step. After (once the shared document took it):
        // what is typed next is not either.
        manager.stopCapturing();
        manager.doc.once("afterTransaction", () => manager.stopCapturing());
        return true;
      },
    }),
  ],
});

/** Dispatches a control's transaction as one change and one undo step. */
export function dispatchStep(editor: Editor, tr: Transaction): void {
  editor.view.dispatch(oneUndoStep(tr));
}

export function canUndo(editor: Editor): boolean {
  return editor.can().undo();
}

export function canRedo(editor: Editor): boolean {
  return editor.can().redo();
}
