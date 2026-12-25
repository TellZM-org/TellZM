export type Box = { left: number; top: number; width: number; height: number };
type Size = { width: number; height: number };

/** Space between the card, the element it explains and the edge of the window. */
const GAP = 12;
/** Below this width there is no room beside an element: the card stands at the top or the bottom. */
const NARROW = 640;

const within = (value: number, size: number, room: number) => Math.max(GAP, Math.min(value, room - size - GAP));

/** Where the card stands: beside the element it explains, never over it when there is room, always inside the window. */
export function placeCard(target: Box | null, card: Size, view: Size): { left: number; top: number } {
  const middle = { left: (view.width - card.width) / 2, top: (view.height - card.height) / 2 };
  if (view.width < NARROW) {
    const isLow = target !== null && target.top + target.height / 2 > view.height / 2;
    return { left: middle.left, top: isLow ? GAP : view.height - card.height - GAP };
  }
  if (!target) return middle;
  const right = target.left + target.width + GAP;
  const below = target.top + target.height + GAP;
  const left = target.left - card.width - GAP;
  const above = target.top - card.height - GAP;
  const top = within(target.top, card.height, view.height);
  const start = within(target.left, card.width, view.width);
  if (right + card.width + GAP <= view.width) return { left: right, top };
  if (below + card.height + GAP <= view.height) return { left: start, top: below };
  if (left >= GAP) return { left, top };
  if (above >= GAP) return { left: start, top: above };
  return { left: view.width - card.width - GAP, top: view.height - card.height - GAP };
}
