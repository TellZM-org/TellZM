import type { DragEndEvent } from "@dnd-kit/core";

export type NextTo = { taskId: string; side: "before" | "after" };

/**
 * Beside which card a card was dropped. `cards` are the ids in that column as they
 * are shown. Null in an empty column; dropped on the column itself: after the last one.
 */
export function dropPlace({ active, over }: Pick<DragEndEvent, "active" | "over">, cards: string[]): NextTo | null {
  const moved = String(active.id);
  const at = over ? cards.indexOf(String(over.id)) : -1;
  if (!over || at < 0) {
    const last = cards.filter((id) => id !== moved).at(-1);
    return last ? { taskId: last, side: "after" } : null;
  }
  const from = cards.indexOf(moved);
  // Within a column the cards make way while dragging: the card takes the place of the one it is over.
  if (from >= 0) return { taskId: String(over.id), side: from < at ? "after" : "before" };
  const card = active.rect.current.translated;
  const isBelow = card !== null && card.top + card.height / 2 > over.rect.top + over.rect.height / 2;
  return { taskId: String(over.id), side: isBelow ? "after" : "before" };
}
