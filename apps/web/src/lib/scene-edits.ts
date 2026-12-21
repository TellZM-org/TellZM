import type { Connection, Group, Scene, Shape } from "@axon/shared-types";

/**
 * What one person has changed on a board and the server does not have yet.
 *
 * Kept by element, not worked out later from two whole scenes: a scene that has
 * been through the canvas is written a little differently from the stored one, so
 * a comparison would call every element changed, and saving would undo what
 * others did to them.
 */
export type SceneEdits = {
  /** By id: the element as this person left it, null when they deleted it. */
  elements: Map<string, EditedElement | null>;
  /** The ids of the shapes from back to front, when this person has moved one to the front or back. */
  order: readonly string[] | null;
};
type EditedElement = { kind: "shape"; item: Shape } | { kind: "connection"; item: Connection };

/** Each element's content as text, from back to front. */
export type SceneContent = { shapes: Map<string, string>; connections: Map<string, string> };

export const noEdits = (): SceneEdits => ({ elements: new Map(), order: null });
export const hasEdits = (edits: SceneEdits): boolean => edits.elements.size > 0 || edits.order !== null;

/** Both, where `later` wins. */
export function joinEdits(earlier: SceneEdits, later: SceneEdits): SceneEdits {
  return { elements: new Map([...earlier.elements, ...later.elements]), order: later.order ?? earlier.order };
}

export function contentOfScene(scene: Scene, toText: (element: Shape | Connection) => string): SceneContent {
  return {
    shapes: new Map(scene.shapes.map((s) => [s.id, toText(s)])),
    connections: new Map(scene.connections.map((c) => [c.id, toText(c)])),
  };
}

export function sameContent(a: SceneContent, b: SceneContent): boolean {
  const same = (x: Map<string, string>, y: Map<string, string>) => {
    if (x.size !== y.size) return false;
    const others = y.entries();
    for (const [id, text] of x) {
      const [otherId, otherText] = others.next().value ?? [];
      if (id !== otherId || text !== otherText) return false;
    }
    return true;
  };
  return same(a.shapes, b.shapes) && same(a.connections, b.connections);
}

/** What changed on the canvas between two reports of it. `next` is the scene `after` describes. */
export function editsBetween(before: SceneContent, after: SceneContent, next: Scene): SceneEdits {
  const edits = noEdits();
  for (const item of next.shapes) {
    if (before.shapes.get(item.id) !== after.shapes.get(item.id)) edits.elements.set(item.id, { kind: "shape", item });
  }
  for (const item of next.connections) {
    if (before.connections.get(item.id) !== after.connections.get(item.id)) edits.elements.set(item.id, { kind: "connection", item });
  }
  // An arrow that lost one of its ends is a shape from then on, under the same id: not deleted.
  const there = (id: string) => after.shapes.has(id) || after.connections.has(id);
  for (const id of [...before.shapes.keys(), ...before.connections.keys()]) {
    if (!there(id)) edits.elements.set(id, null);
  }
  const stayed = (from: SceneContent, other: SceneContent) => [...from.shapes.keys()].filter((id) => other.shapes.has(id));
  const was = stayed(before, after);
  if (stayed(after, before).some((id, i) => id !== was[i])) edits.order = [...after.shapes.keys()];
  return edits;
}

/** The server's scene with this person's changes on it. Elements without one stay as the server has them. */
export function applyEdits(server: Scene, edits: SceneEdits): Scene {
  if (!hasEdits(edits)) return server;
  const shapes = inOrder(withEdits(server.shapes, edits, (e) => (e.kind === "shape" ? e.item : null)), edits.order);
  const ids = new Set<string>(shapes.map((s) => s.id));
  // Someone may have deleted the shape an arrow points to; the server refuses a scene with such an arrow.
  const connections = withEdits(server.connections, edits, (e) => (e.kind === "connection" ? e.item : null)).filter(
    (c) => ids.has(c.fromShapeId) && ids.has(c.toShapeId),
  );
  return { ...server, shapes, connections, groups: groupsOf(server, shapes, edits) };
}

function withEdits<T extends { id: string }>(list: readonly T[], edits: SceneEdits, pick: (e: EditedElement) => T | null): T[] {
  const known = new Set(list.map((item) => item.id));
  const result: T[] = [];
  for (const item of list) {
    const edit = edits.elements.get(item.id);
    const now = edit === undefined ? item : edit && pick(edit);
    if (now) result.push(now);
  }
  for (const [id, edit] of edits.elements) {
    const added = edit && !known.has(id) ? pick(edit) : null;
    if (added) result.push(added);
  }
  return result;
}

function inOrder(shapes: Shape[], order: readonly string[] | null): Shape[] {
  if (!order) return shapes;
  const place = new Map(order.map((id, i) => [id, i]));
  // What others have added since is not in the order: it lies on top, as anything new.
  return [...shapes].sort((a, b) => (place.get(a.id) ?? order.length) - (place.get(b.id) ?? order.length));
}

function groupsOf(server: Scene, shapes: readonly Shape[], edits: SceneEdits): Group[] {
  const before = new Map<string, Group>(server.groups.map((g) => [g.id, g]));
  const members = new Map<string, Shape["id"][]>(server.groups.map((g) => [g.id, []]));
  for (const shape of shapes) {
    const groups = new Set<string>(shape.groupIds);
    if (!edits.elements.has(shape.id)) for (const g of server.groups) if (g.shapeIds.includes(shape.id)) groups.add(g.id);
    for (const id of groups) members.set(id, [...(members.get(id) ?? []), shape.id]);
  }
  const filled = [...members].filter(([, shapeIds]) => shapeIds.length > 0);
  const left = new Set(filled.map(([id]) => id));
  return filled.map(([id, shapeIds]) => {
    const parent = before.get(id)?.parentGroupId ?? null;
    return { id, shapeIds, parentGroupId: parent && left.has(parent) ? parent : null };
  });
}
