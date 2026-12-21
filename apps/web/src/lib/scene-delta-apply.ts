import type { Scene, Shape, SceneDelta } from "@axon/shared-types";

/**
 * Feature 066 Phase 2 — live-apply scene reducer.
 *
 * Pure function: folds a single `SceneDelta` (a socket payload describing one
 * remote mutation) onto a platform `Scene`, returning a NEW scene. No
 * Excalidraw types, no React — this is the reducer the Excalidraw bridge
 * calls on every `whiteboard:scene_changed` event.
 *
 * Idempotent: adds upsert by id (re-applying the same delta twice is a
 * no-op the second time), deletes are remove-if-present. Never mutates the
 * input scene or its arrays.
 *
 * `opts.skipShapeIds` lets the caller protect shapes the local user is
 * actively editing from being clobbered by an incoming remote delta —
 * connections and groups have no such protection (they apply unconditionally).
 */
type Opts = { skipShapeIds?: ReadonlySet<string> };

export function applyDeltaToScene(scene: Scene, delta: SceneDelta, opts: Opts = {}): Scene {
  const skip = opts.skipShapeIds ?? new Set<string>();

  const upsertShape = (shapes: Shape[], s: Shape): Shape[] => {
    if (skip.has(s.id)) return shapes;
    const i = shapes.findIndex((x) => x.id === s.id);
    if (i === -1) return [...shapes, s];
    const next = shapes.slice();
    next[i] = s;
    return next;
  };

  switch (delta.kind) {
    case "shape_added":
      return { ...scene, shapes: upsertShape(scene.shapes, delta.shape) };

    case "shapes_added":
      return { ...scene, shapes: delta.shapes.reduce(upsertShape, scene.shapes) };

    case "shape_updated": {
      if (skip.has(delta.shapeId)) return scene;
      return {
        ...scene,
        shapes: scene.shapes.map((s) => (s.id === delta.shapeId ? ({ ...s, ...delta.patch } as Shape) : s)),
      };
    }

    case "shape_deleted":
      if (skip.has(delta.shapeId)) return scene;
      return {
        ...scene,
        shapes: scene.shapes.filter((s) => s.id !== delta.shapeId),
        connections: scene.connections.filter((c) => !delta.droppedConnections.includes(c.id)),
      };

    case "shapes_deleted": {
      const del = new Set(delta.shapeIds.filter((id) => !skip.has(id)));
      const dropC = new Set(delta.droppedConnections);
      return {
        ...scene,
        shapes: scene.shapes.filter((s) => !del.has(s.id)),
        connections: scene.connections.filter((c) => !dropC.has(c.id)),
      };
    }

    case "shapes_repositioned": {
      const byId = new Map(delta.positions.filter((p) => !skip.has(p.id)).map((p) => [p.id, p]));
      return {
        ...scene,
        shapes: scene.shapes.map((s) => {
          const p = byId.get(s.id);
          return p ? { ...s, x: p.x, y: p.y } : s;
        }),
      };
    }

    case "connection_added": {
      const i = scene.connections.findIndex((c) => c.id === delta.connection.id);
      const connections =
        i === -1
          ? [...scene.connections, delta.connection]
          : scene.connections.map((c) => (c.id === delta.connection.id ? delta.connection : c));
      return { ...scene, connections };
    }

    case "connection_updated":
      return {
        ...scene,
        connections: scene.connections.map((c) => (c.id === delta.connectionId ? { ...c, ...delta.patch } : c)),
      };

    case "connection_deleted":
      return { ...scene, connections: scene.connections.filter((c) => c.id !== delta.connectionId) };

    case "group_added": {
      const i = scene.groups.findIndex((g) => g.id === delta.group.id);
      const groups =
        i === -1 ? [...scene.groups, delta.group] : scene.groups.map((g) => (g.id === delta.group.id ? delta.group : g));
      const affected = new Set(delta.affectedShapeIds);
      const shapes = scene.shapes.map((s) =>
        affected.has(s.id)
          ? s.groupIds.includes(delta.group.id)
            ? s
            : { ...s, groupIds: [...s.groupIds, delta.group.id] }
          : s,
      );
      return { ...scene, groups, shapes };
    }

    case "group_deleted": {
      const groups = scene.groups.filter((g) => g.id !== delta.groupId);
      const affected = new Set(delta.affectedShapeIds);
      const shapes = scene.shapes.map((s) =>
        affected.has(s.id) ? { ...s, groupIds: s.groupIds.filter((g) => g !== delta.groupId) } : s,
      );
      return { ...scene, groups, shapes };
    }

    case "scene_replaced": {
      if (skip.size === 0) return delta.scene;
      // Keep the local (in-progress) version of any skipped shape.
      const localById = new Map(scene.shapes.filter((s) => skip.has(s.id)).map((s) => [s.id, s]));
      const merged = delta.scene.shapes.map((s) => localById.get(s.id) ?? s);
      for (const [id, s] of localById) if (!merged.some((m) => m.id === id)) merged.push(s);
      return { ...delta.scene, shapes: merged };
    }
  }
}
