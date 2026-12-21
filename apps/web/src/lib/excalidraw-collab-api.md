# Excalidraw Collaboration API Surface — pinned to `@excalidraw/excalidraw@0.18.1`

Research spike for feature 066 Phase 1, Task 5. Purpose: pin the exact collaboration-related
type shapes exposed by the installed Excalidraw package so the live-cursors task (Task 6+) can
wire against confirmed signatures instead of guessing.

**Installed version:** `0.18.1` (confirmed via
`node_modules/@excalidraw/excalidraw/package.json`, matches `apps/web/package.json`'s
`"@excalidraw/excalidraw": "^0.18.1"`).

**Source files** (all under
`node_modules/@excalidraw/excalidraw/dist/types/excalidraw/`, hoisted to the repo root
`node_modules/` — not present under `apps/web/node_modules/`):
- `types.d.ts` — `ExcalidrawProps`, `Collaborator`, `CollaboratorPointer`, `SocketId`,
  `AppState`, `SceneData`, `ExcalidrawImperativeAPI`
- `components/App.d.ts` — the concrete `updateScene` method signature that
  `ExcalidrawImperativeAPI["updateScene"]` is typed as (`InstanceType<typeof App>["updateScene"]`)
- `gesture.d.ts` — `Gesture` (referenced by `onPointerUpdate`'s `pointersMap`)

---

## 1. `onPointerUpdate` prop (`ExcalidrawProps`, `types.d.ts` ~L410)

```ts
onPointerUpdate?: (payload: {
  pointer: {
    x: number;
    y: number;
    tool: "pointer" | "laser";
  };
  button: "down" | "up";
  pointersMap: Gesture["pointers"]; // Map<number, { x: number; y: number }>
}) => void;
```

- `pointer.tool` distinguishes a normal cursor from the laser-pointer tool — both fire this
  callback.
- `pointersMap` is for multi-touch gestures (pinch/zoom), not for collaborator cursors — not
  needed for the live-cursors feature.
- **Coordinate space:** the `.d.ts` carries no comment stating this explicitly (unlike the
  `CollaboratorPointer` fields below, which also lack a coordinate-space comment). This is
  external, documented Excalidraw behavior, not something confirmed by the type declaration
  itself: `onPointerUpdate` fires with scene coordinates (already adjusted for the canvas's
  current scroll/zoom), the same coordinate space `Collaborator.pointer.x/y` expects. Flag this
  as a "verify at integration time" item — build a small pointer-move probe and log both
  `payload.pointer` and `appState.scrollX/scrollY/zoom` before trusting it in the live-cursors
  task, since this line item was not independently confirmed by static types.

## 2. `Collaborator` type (`types.d.ts` L26–43)

```ts
export type SocketId = string & { _brand: "SocketId" };

export type Collaborator = Readonly<{
  pointer?: CollaboratorPointer;
  button?: "up" | "down";
  selectedElementIds?: AppState["selectedElementIds"]; // Readonly<{ [id: string]: true }>
  username?: string | null;
  userState?: UserIdleState;
  color?: {
    background: string;
    stroke: string;
  };
  avatarUrl?: string;
  id?: string;
  socketId?: SocketId;
  isCurrentUser?: boolean;
  isInCall?: boolean;
  isSpeaking?: boolean;
  isMuted?: boolean;
}>;

export type CollaboratorPointer = {
  x: number;
  y: number;
  tool: "pointer" | "laser";
  /** Whether to render cursor + username. Useful when you only want to render
   *  laser trail. @default true */
  renderCursor?: boolean;
  /** Explicit laser color. @default string collaborator's cursor color */
  laserColor?: string;
};
```

Notes / discrepancies vs. the task-brief expectation:
- Matches the expected fields (`pointer`, `button`, `selectedElementIds`, `username`, `color`,
  `avatarUrl`) exactly, including `color: { background, stroke }`.
- `SocketId` is a **branded string** (`string & { _brand: "SocketId" }`), not a plain `string`.
  TypeScript will reject a raw string literal assigned where `SocketId` is expected without a
  cast (e.g. `id as SocketId`, or use Excalidraw's own socket id if one is already typed as
  `SocketId` elsewhere in the app).
- `id` (plain `string`, optional) and `socketId` (`SocketId`, optional) are **two separate
  optional fields** — the brief only mentioned an `id`/`socketId` field generically; in 0.18.1
  both exist independently. `AppState.collaborators` and `SceneData.collaborators` are keyed by
  `SocketId` (see §3), so `socketId` is the field that should mirror the Map key, while `id` is a
  looser app-level identifier (not required to be unique or to match the key).
- Extra fields not mentioned in the brief: `userState` (`UserIdleState`), `isCurrentUser`,
  `isInCall`, `isSpeaking`, `isMuted` — these support presence/idle-state and voice-call UI that
  Excalidraw ships but this feature isn't using yet. Safe to omit when constructing
  `Collaborator` objects (all optional).

## 3. `updateScene` — confirmed `collaborators` shape: **`Map`, not an array**

`ExcalidrawImperativeAPI.updateScene` is typed as
`InstanceType<typeof App>["updateScene"]` (`types.d.ts` L604), i.e. it is literally the `App`
component's own method. Its concrete signature (`components/App.d.ts` ~L370):

```ts
updateScene: <K extends keyof AppState>(sceneData: {
  elements?: SceneData["elements"];
  appState?: Pick<AppState, K> | null | undefined;
  collaborators?: SceneData["collaborators"]; // Map<SocketId, Collaborator>
  captureUpdate?: SceneData["captureUpdate"];
}) => void;
```

Where `SceneData` (`types.d.ts` ~L465) is:

```ts
export type SceneData = {
  elements?: ImportedDataState["elements"];
  appState?: ImportedDataState["appState"];
  collaborators?: Map<SocketId, Collaborator>;
  captureUpdate?: CaptureUpdateActionType;
};
```

**Confirmed: `collaborators` is `Map<SocketId, Collaborator>`, matching the task-brief
expectation exactly** — not an array, not a plain object/record. This mirrors `AppState`'s own
`collaborators: Map<SocketId, Collaborator>` field (`types.d.ts` L314, non-optional there), so
the value handed to `updateScene({ collaborators })` should be built the same way the library
stores it internally: one `Map` entry per remote collaborator, keyed by their `SocketId`, replacing
the whole map on each call (there is no merge/patch variant — `updateScene` takes the full map).

## 4. Code sketch — emit + apply (confirmed field names only)

```ts
// (a) emit local pointer moves to the room
<Excalidraw
  onPointerUpdate={({ pointer, button }) => {
    socket.emit("presence:pointer", {
      x: pointer.x,
      y: pointer.y,
      tool: pointer.tool,
      button,
    });
  }}
  excalidrawAPI={(api) => { excalidrawApiRef.current = api; }}
/>

// (b) build the collaborators Map from remote presence and apply it
function applyRemoteCollaborators(remote: RemotePresence[]) {
  const collaborators = new Map<SocketId, Collaborator>(
    remote.map((r) => [
      r.socketId as SocketId,
      {
        pointer: { x: r.x, y: r.y, tool: r.tool },
        username: r.username,
        color: { background: r.color, stroke: r.color },
        socketId: r.socketId as SocketId,
      },
    ]),
  );
  excalidrawApiRef.current?.updateScene({ collaborators });
}
```

---

## Summary for Task 6 (live cursors)

| Question | Answer |
|---|---|
| `onPointerUpdate` payload shape | `{ pointer: {x,y,tool}, button, pointersMap }` — confirmed |
| `Collaborator` shape | Confirmed, matches brief plus 5 extra optional fields (presence/call UI) |
| `updateScene({ collaborators })` type | **`Map<SocketId, Collaborator>`** — confirmed, not an array |
| `SocketId` | Branded `string`, requires a cast from plain strings |
| Pointer coordinate space | Assumed scene-space per Excalidraw docs; **not** stated in the `.d.ts` comments — verify empirically before relying on it |
