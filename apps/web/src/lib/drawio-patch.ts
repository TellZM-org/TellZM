/**
 * Which of the other editors' changes to a draw.io diagram have arrived here.
 *
 * Every open editor numbers its changes ("patches") and names itself with an id
 * of its own: one person can have the diagram open twice, and starts again at 1
 * after a reload. Each save says which changes of that editor it contains, so
 * this one knows whether its canvas has them all or has to fetch the diagram.
 */

/** Client → server: a local diff-sync patch captured from drawio's autosave. */
export type DrawioPatchOutbound = {
  whiteboardId: string;
  patch: unknown;
  /** Not read any more; tabs opened before this version still compare it. */
  checksum: string;
  clientId: string;
  seq: number;
};

/** Server → room: the same payload, stamped with the originating user's id. */
export type DrawioPatchMessage = Omit<DrawioPatchOutbound, "clientId"> & { actorId: string; clientId?: string };

/** What a save contains: the editor's own changes up to `seq`. */
export type DrawioEditor = { id: string; seq: number };

type Arrived = { seq: number; missed: boolean };

export class ArrivedPatches {
  private readonly editors = new Map<string, Arrived>();

  /** True when the patch is new and belongs on the canvas. */
  accept(msg: Pick<DrawioPatchMessage, "actorId" | "clientId" | "seq">): boolean {
    // A tab from before this version has no id of its own.
    const id = msg.clientId ?? msg.actorId;
    const known = this.editors.get(id) ?? { seq: 0, missed: false };
    if (msg.seq <= known.seq && msg.clientId !== undefined) return false;
    this.editors.set(id, { seq: msg.seq, missed: known.missed || msg.seq !== known.seq + 1 });
    return true;
  }

  /** Has everything in this save arrived here? If not, the caller fetches the diagram, and then it has. */
  haveAllOf(editor: DrawioEditor | undefined): boolean {
    if (!editor) return false;
    const known = this.editors.get(editor.id) ?? { seq: 0, missed: false };
    const all = known.seq >= editor.seq && !known.missed;
    this.editors.set(editor.id, { seq: Math.max(known.seq, editor.seq), missed: false });
    return all;
  }
}
