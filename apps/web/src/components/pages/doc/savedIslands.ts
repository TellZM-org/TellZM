/**
 * What the server holds for each top-level island, as of the last save that
 * answered (spec 079 T095).
 *
 * An embed, a button and an inline form are served from their stored row: the
 * server reads the row's settings, not the editor's. Until the save that
 * carries a change of settings has answered, such an island would ask the
 * server about settings it does not have yet. The editor therefore keeps, per
 * block id, the `content` and `props` last stored; an island whose own values
 * differ is "unsaved" and waits. In REST mode the store is filled from the
 * loaded rows and moved on by each answered save; in live mode the projection
 * supplies it (Phase 7).
 */
import { deepEqual, isIslandBlockType } from "@axon/page-doc";
import type { PageDocJSON } from "@axon/page-doc";
import type { SaveBlock } from "./saveBody";

type Stored = { content: unknown; props: Record<string, unknown> };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stored(content: unknown, props: unknown): Stored {
  return { content: content === undefined ? null : content, props: isRecord(props) ? props : {} };
}

export class SavedIslands {
  private saved = new Map<string, Stored>();
  private listeners = new Set<() => void>();
  private version = 0;

  /** Filled from the document as it was loaded: what the rows hold. */
  constructor(doc: PageDocJSON) {
    for (const node of doc.content ?? []) {
      const attrs = isRecord(node.attrs) ? node.attrs : {};
      const id = attrs.blockId;
      if (node.type !== "island" || typeof id !== "string" || id === "" || !isIslandBlockType(attrs.blockType)) continue;
      this.saved.set(id, stored(attrs.content, attrs.props));
    }
  }

  /** Whether the server holds exactly these settings for the block. */
  isSaved(blockId: string, content: unknown, props: unknown): boolean {
    const held = this.saved.get(blockId);
    if (held === undefined) return false;
    const mine = stored(content, props);
    return deepEqual(held.content, mine.content) && deepEqual(held.props, mine.props);
  }

  /**
   * A save answered with these blocks. Returns the ids of islands whose stored
   * settings changed (new ones included); listeners are told only by `notify`,
   * so the caller can invalidate cached data first.
   */
  commit(blocks: SaveBlock[]): string[] {
    const next = new Map<string, Stored>();
    const changed: string[] = [];
    for (const block of blocks) {
      if ("opaque" in block || !isIslandBlockType(block.type)) continue;
      const value = stored(block.content, block.props);
      next.set(block.id, value);
      const before = this.saved.get(block.id);
      if (before === undefined || !deepEqual(before.content, value.content) || !deepEqual(before.props, value.props)) changed.push(block.id);
    }
    this.saved = next;
    this.version += 1;
    return changed;
  }

  notify(): void {
    for (const listener of this.listeners) listener();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getVersion = (): number => this.version;
}
