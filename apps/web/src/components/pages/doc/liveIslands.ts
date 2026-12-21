/**
 * Live mode: what the server holds for each island (trap 8).
 *
 * An embed, a button and an inline form are served from their stored row. In
 * REST mode the saver's answers move `SavedIslands` on; in live mode the rows
 * are written by the server's projection, which tells the workspace
 * `page:updated {pageId}` after each pass that wrote. When an island of this
 * editor is not stored as it is shown, that event makes the editor read the
 * rows once and commit them; nothing is read while every island is stored.
 */
import { useEffect } from "react";
import type { Editor } from "@tiptap/core";
import { useQueryClient } from "@tanstack/react-query";
import { fetchPageDetail, pageKeys } from "../../../hooks/usePages";
import { getSocket } from "../../../lib/socket";
import { saveBodyOfRows } from "./saveBody";
import type { SavedIslands } from "./savedIslands";
import type { PageLiveProvider } from "./PageLiveProvider";

/** Whether a top-level island of the editor is not stored as it is shown. */
export function hasUnsavedIsland(editor: Editor, islands: SavedIslands): boolean {
  let unsaved = false;
  editor.state.doc.forEach((node) => {
    if (unsaved || node.type.name !== "island") return;
    const id: unknown = node.attrs.blockId;
    if (typeof id === "string" && id !== "" && !islands.isSaved(id, node.attrs.content, node.attrs.props)) unsaved = true;
  });
  return unsaved;
}

export function useLiveIslands(provider: PageLiveProvider | null, pageId: string, islands: SavedIslands, editor: Editor | null): void {
  const qc = useQueryClient();
  useEffect(() => {
    if (provider === null || editor === null) return;
    const socket = getSocket();
    if (socket === null) return;
    let stopped = false;
    let reading = false;
    let again = false;
    const read = async (): Promise<void> => {
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      try {
        const fresh = await fetchPageDetail(pageId);
        if (stopped) return;
        const body = saveBodyOfRows(fresh.blocks ?? []);
        if (body === null) return;
        const changed = islands.commit(body.blocks);
        for (const id of changed) void qc.invalidateQueries({ queryKey: pageKeys.embed(pageId, id) });
        islands.notify();
      } catch {
        // The next pass that writes is another chance.
      } finally {
        reading = false;
        if (again && !stopped) {
          again = false;
          void read();
        }
      }
    };
    const onUpdated = (payload: unknown) => {
      if (stopped || typeof payload !== "object" || payload === null || !("pageId" in payload) || payload.pageId !== pageId) return;
      if (!editor.isDestroyed && hasUnsavedIsland(editor, islands)) void read();
    };
    socket.on("page:updated", onUpdated);
    return () => {
      stopped = true;
      socket.off("page:updated", onUpdated);
    };
  }, [provider, editor, pageId, islands, qc]);
}
