import { describe, expect, it } from "vitest";
import type { DragEndEvent } from "@dnd-kit/core";
import { dropPlace } from "../dropPlace";

const box = (top: number) => ({ top, height: 100, left: 0, right: 0, bottom: top + 100, width: 0 });
const drop = (moved: string, over: string | null, cardTop = 0) =>
  ({
    active: { id: moved, rect: { current: { initial: null, translated: box(cardTop) } } },
    over: over === null ? null : { id: over, rect: box(500) },
  }) as unknown as DragEndEvent;

describe("dropPlace", () => {
  it.each([
    ["down, onto c", "a", "c", { taskId: "c", side: "after" }],
    ["up, onto a", "c", "a", { taskId: "a", side: "before" }],
  ])("within a column: %s", (_case, moved, over, place) => {
    expect(dropPlace(drop(moved, over), ["a", "b", "c", "d"])).toEqual(place);
  });

  it("from another column: by the half of the card it was dropped on", () => {
    expect(dropPlace(drop("x", "b", 420), ["a", "b"])).toEqual({ taskId: "b", side: "before" });
    expect(dropPlace(drop("x", "b", 580), ["a", "b"])).toEqual({ taskId: "b", side: "after" });
  });

  it("on the column itself: after the last other card; nothing to stand beside in an empty one", () => {
    expect(dropPlace(drop("x", "column"), ["a", "b"])).toEqual({ taskId: "b", side: "after" });
    expect(dropPlace(drop("b", "column"), ["a", "b"])).toEqual({ taskId: "a", side: "after" });
    expect(dropPlace(drop("x", "column"), [])).toBeNull();
  });
});
