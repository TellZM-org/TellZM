/**
 * Changes that come from the shared document (spec 079, Phase 7): another
 * person's update, or this person's undo and redo, which the collaboration undo
 * manager makes in the shared document. y-prosemirror applies each of them to
 * the editor as one transaction that replaces the whole page.
 *
 * Nothing repairs or rewrites such a transaction in the editor: what arrives was
 * made (and repaired) where it was typed, and a repair here would be written to
 * the shared document by every client that received it (trap 3). The block id
 * plugin and the table plugin skip them themselves; `RemoteTransactionGuard`
 * tells the plugins of Tiptap that would act on them (autolink, the clearing
 * of an emptied document) to leave them alone.
 */
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { Transaction } from "@tiptap/pm/state";
import { ySyncPluginKey } from "y-prosemirror";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether the transaction is y-prosemirror's application of a change that came from Yjs. */
export function isFromYjs(tr: Transaction): boolean {
  const meta: unknown = tr.getMeta(ySyncPluginKey);
  return isRecord(meta) && meta.isChangeOrigin === true;
}

export const RemoteTransactionGuard = Extension.create({
  name: "pageDocRemoteTransactionGuard",
  addProseMirrorPlugins: () => [
    new Plugin({
      key: new PluginKey("pageDocRemoteTransactionGuard"),
      filterTransaction(tr) {
        if (isFromYjs(tr)) tr.setMeta("preventAutolink", true).setMeta("preventClearDocument", true);
        return true;
      },
    }),
  ],
});
