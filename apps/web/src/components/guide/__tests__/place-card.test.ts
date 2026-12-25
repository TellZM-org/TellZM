import { describe, expect, it } from "vitest";
import { placeCard, type Box } from "../place-card";

const card = { width: 352, height: 200 };
const wide = { width: 1400, height: 900 };
const phone = { width: 390, height: 800 };
const covers = (at: { left: number; top: number }, box: Box) =>
  at.left < box.left + box.width && box.left < at.left + card.width && at.top < box.top + box.height && box.top < at.top + card.height;

describe("where the card stands", () => {
  it.each<[string, Box]>([
    ["a line of the menu", { left: 8, top: 300, width: 224, height: 32 }],
    ["the last line of the menu", { left: 8, top: 860, width: 224, height: 32 }],
    ["a button at the top right", { left: 1360, top: 10, width: 28, height: 28 }],
    ["a button at the bottom right", { left: 1300, top: 850, width: 80, height: 30 }],
    ["a wide form", { left: 500, top: 100, width: 800, height: 200 }],
  ])("%s: beside it and inside the window", (_name, box) => {
    const at = placeCard(box, card, wide);
    expect(covers(at, box)).toBe(false);
    expect(at.left).toBeGreaterThanOrEqual(0);
    expect(at.top).toBeGreaterThanOrEqual(0);
    expect(at.left + card.width).toBeLessThanOrEqual(wide.width);
    expect(at.top + card.height).toBeLessThanOrEqual(wide.height);
  });

  it("is in the middle without an element", () => {
    expect(placeCard(null, card, wide)).toEqual({ left: 524, top: 350 });
  });

  it("is in the corner when the element fills the window", () => {
    expect(placeCard({ left: 0, top: 0, width: 1400, height: 900 }, card, wide)).toEqual({ left: 1036, top: 688 });
  });

  it("is at the far edge on a phone", () => {
    expect(placeCard({ left: 10, top: 700, width: 100, height: 40 }, card, phone).top).toBe(12);
    expect(placeCard({ left: 10, top: 20, width: 100, height: 40 }, card, phone).top).toBe(588);
  });
});
