import { expect, it } from "vitest";
import { kanbanCollisionDetection } from "../collisionDetection";

type Box = [left: number, top: number, width: number, height: number];
const rectOf = ([left, top, width, height]: Box) => ({ left, top, width, height, right: left + width, bottom: top + height });

// Two columns: one with two cards and a milestone box holding a third card, and an empty one.
const BOARD: Array<{ id: string; type: string; box: Box }> = [
  { id: "wrapper-a", type: "section", box: [0, 0, 100, 600] },
  { id: "a", type: "COLUMN", box: [0, 0, 100, 600] },
  { id: "a1", type: "TASK", box: [5, 10, 90, 40] },
  { id: "a2", type: "TASK", box: [5, 60, 90, 40] },
  { id: "m", type: "MILESTONE", box: [5, 120, 90, 100] },
  { id: "m1", type: "TASK", box: [10, 130, 80, 40] },
  { id: "b", type: "GROUPED_COLUMN", box: [120, 0, 100, 600] },
];

function over(moved: string, pointer: { x: number; y: number } | null) {
  const { x, y } = pointer ?? { x: 50, y: 80 };
  return kanbanCollisionDetection({
    active: { id: moved, data: { current: { type: "TASK" } } },
    collisionRect: rectOf([x - 45, y - 20, 90, 40]),
    droppableRects: new Map(BOARD.map(({ id, box }) => [id, rectOf(box)])),
    droppableContainers: BOARD.map(({ id, type }) => ({ id, data: { current: { type } } })),
    pointerCoordinates: pointer,
  } as never)[0]?.id;
}

it("an empty column takes the card, though a card of its neighbour is nearer than its middle", () => {
  expect(over("a1", { x: 125, y: 70 })).toBe("b");
});

it("in a column with cards the nearest card is the place", () => {
  expect(over("m1", { x: 50, y: 82 })).toBe("a2");
  expect(over("a1", { x: 50, y: 500 })).toBe("a2");
});

it("a milestone's box comes before the column it stands in", () => {
  expect(over("a1", { x: 50, y: 200 })).toBe("m1");
});

it("without a pointer, as with the keyboard, the nearest place counts", () => {
  expect(over("a1", null)).toBe("a2");
});
