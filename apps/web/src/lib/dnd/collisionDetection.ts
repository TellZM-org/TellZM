import {
  closestCenter,
  closestCorners,
  pointerWithin,
  type CollisionDetection,
  type ClientRect,
  type DroppableContainer,
} from "@dnd-kit/core";

type DropData = { type?: string } | undefined;
const typeOf = (c: DroppableContainer) => (c.data.current as DropData)?.type;
const COLUMN_TYPES = new Set(["COLUMN", "GROUPED_COLUMN", "MILESTONE"]);

/**
 * The column under the pointer decides, not the nearest card: in an empty column
 * a card of the neighbouring one may be nearer. Undefined without a pointer
 * (keyboard) and beside every column.
 */
function targetUnderPointer(args: Parameters<CollisionDetection>[0], containers: DroppableContainer[]) {
  const columns = containers.filter((c) => COLUMN_TYPES.has(typeOf(c) ?? ""));
  // The smallest comes first: a milestone before the column it stands in.
  const column = pointerWithin({ ...args, droppableContainers: columns })[0];
  const rect = column && args.droppableRects.get(column.id);
  if (!rect) return undefined;

  const milestones = columns.filter((c) => typeOf(c) === "MILESTONE" && c.id !== column.id);
  const isIn = (outer: ClientRect, x: number, y: number) =>
    x >= outer.left && x <= outer.right && y >= outer.top && y <= outer.bottom;
  const cards = containers.filter((c) => {
    const card = typeOf(c) === "TASK" ? args.droppableRects.get(c.id) : undefined;
    if (!card) return false;
    const x = card.left + card.width / 2;
    const y = card.top + card.height / 2;
    return isIn(rect, x, y) && !milestones.some((m) => {
      const box = args.droppableRects.get(m.id);
      return box !== undefined && isIn(box, x, y);
    });
  });
  const nearest = closestCenter({ ...args, droppableContainers: cards })[0];
  return [nearest ?? column];
}

export const kanbanCollisionDetection: CollisionDetection = (args) => {
  const { active, droppableContainers } = args;

  if (!active) return [];

  const activeData = active.data.current as { type?: string; task?: { sectionId?: string } } | undefined;
  const activeType = activeData?.type;
  const activeSectionId = activeData?.task?.sectionId;

  // When the active item is a TASK, the outer SortableKanbanColumn wrapper
  // (type "SECTION") covers the entire column body and will always win as
  // the closest target — blocking task-to-task reordering and column drops.
  // Filter those out so inner TaskCard / COLUMN / MILESTONE droppables can
  // claim the collision instead. Same idea when dragging a SECTION (column
  // reorder): don't let task-level droppables match.
  let filteredContainers = droppableContainers;
  if (activeType === "TASK") {
    filteredContainers = droppableContainers.filter((c) => {
      const t = (c.data.current as { type?: string } | undefined)?.type;
      return t !== "section";
    });

    const target = targetUnderPointer(args, filteredContainers);
    if (target) return target;
  } else if (activeType === "section") {
    // Section/milestone drag — only consider other section-type droppables.
    filteredContainers = droppableContainers.filter((c) => {
      const t = (c.data.current as { type?: string } | undefined)?.type;
      return t !== "TASK" && t !== "COLUMN" && t !== "MILESTONE";
    });
  }
  const filteredArgs = { ...args, droppableContainers: filteredContainers };

  const centerCollisions = closestCenter(filteredArgs);
  if (centerCollisions.length > 0) {
    const firstCollision = centerCollisions[0];
    if (firstCollision) {
      const collisionContainer = filteredContainers.find(
        (c) => c.id === firstCollision.id,
      );
      const collisionData = collisionContainer?.data.current as { type?: string; sectionId?: string } | undefined;
      const collisionSectionId = collisionData?.sectionId;
      if (collisionSectionId === activeSectionId) {
        return centerCollisions;
      }
    }
  }

  return closestCorners(filteredArgs);
};
