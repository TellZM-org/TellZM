"use client";

import { create } from "zustand";
import type { Scene, SceneDelta, WhiteboardSocketEvent } from "@axon/shared-types";

type State = {
  scenes: Record<string, Scene>;
  setScene: (whiteboardId: string, scene: Scene) => void;
  applyServerEvent: (event: WhiteboardSocketEvent) => void;
};

export const useWhiteboardStore = create<State>((set) => ({
  scenes: {},
  setScene: (whiteboardId, scene) =>
    set((s) => ({ scenes: { ...s.scenes, [whiteboardId]: scene } })),
  applyServerEvent: (event) =>
    set((state) => {
      if (event.type !== "whiteboard:scene_changed") return state;
      const { whiteboardId, delta } = event.payload;
      const scene = state.scenes[whiteboardId];
      if (!scene) return state;
      const next = applyDelta(scene, delta);
      if (next === scene) return state;
      return { scenes: { ...state.scenes, [whiteboardId]: next } };
    }),
}));

function applyDelta(scene: Scene, delta: SceneDelta): Scene {
  switch (delta.kind) {
    case "shape_added":
      return { ...scene, shapes: [...scene.shapes, delta.shape] };
    case "shapes_added":
      return { ...scene, shapes: [...scene.shapes, ...delta.shapes] };
    case "shape_updated":
      return {
        ...scene,
        shapes: scene.shapes.map((s) => {
          if (s.id !== delta.shapeId) return s;
          const p = delta.patch;
          const next = { ...s };
          for (const k of Object.keys(p) as Array<keyof typeof p>) {
            if (p[k] !== undefined) (next as unknown as Record<string, unknown>)[k as string] = p[k] as unknown;
          }
          return next;
        }),
      };
    case "shape_deleted":
      return {
        ...scene,
        shapes: scene.shapes.filter((s) => s.id !== delta.shapeId),
        connections: scene.connections.filter((c) => !delta.droppedConnections.includes(c.id)),
      };
    case "shapes_deleted": {
      const ids = new Set(delta.shapeIds);
      return {
        ...scene,
        shapes: scene.shapes.filter((s) => !ids.has(s.id)),
        connections: scene.connections.filter((c) => !delta.droppedConnections.includes(c.id)),
      };
    }
    case "shapes_repositioned": {
      const map = new Map(delta.positions.map((p) => [p.id, p]));
      return {
        ...scene,
        shapes: scene.shapes.map((s) => {
          const p = map.get(s.id);
          return p ? { ...s, x: p.x, y: p.y } : s;
        }),
      };
    }
    case "connection_added":
      return { ...scene, connections: [...scene.connections, delta.connection] };
    case "connection_updated":
      return {
        ...scene,
        connections: scene.connections.map((c) =>
          c.id === delta.connectionId ? { ...c, ...(delta.patch as Partial<typeof c>) } : c,
        ),
      };
    case "connection_deleted":
      return { ...scene, connections: scene.connections.filter((c) => c.id !== delta.connectionId) };
    case "group_added":
      return { ...scene, groups: [...scene.groups, delta.group] };
    case "group_deleted":
      return { ...scene, groups: scene.groups.filter((g) => g.id !== delta.groupId) };
    case "scene_replaced":
      return delta.scene;
  }
}
