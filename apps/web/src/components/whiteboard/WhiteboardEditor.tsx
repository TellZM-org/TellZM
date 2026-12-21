"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { History } from "lucide-react";
import type { Scene, SceneDelta, Whiteboard } from "@axon/shared-types";
import type { AppState, Collaborator, SocketId } from "@excalidraw/excalidraw/types";
import { platformToExcalidraw, excalidrawToPlatform, type ConvertSkeleton } from "../../lib/excalidraw-bridge";
import { applyDeltaToScene } from "../../lib/scene-delta-apply";
import { useReplaceScene } from "../../hooks/useWhiteboards";
import { useWhiteboardRoom } from "../../hooks/useWhiteboardRoom";
import { api, ApiError } from "../../lib/api-client";
import { apiPath } from "../../lib/api-path";
import { applyEdits, contentOfScene, editsBetween, hasEdits, joinEdits, noEdits, sameContent, type SceneContent, type SceneEdits } from "../../lib/scene-edits";
import { useSocketEvent } from "../../lib/socket";
import { WhiteboardImages, type CanvasFile } from "../../lib/whiteboard-images";
import { DEFAULT_LIBRARY_ITEMS } from "../../lib/whiteboard-default-libraries";
import { ensureExcalidrawAssetPath } from "../../lib/excalidraw-asset-path";
import { useVersionsStore } from "../../stores/versions.store";

// Excalidraw is a heavy client-only component. Its internal element types are
// implementation details we don't want to mirror — the bridge in
// `src/lib/excalidraw-bridge.ts` is the only code that touches them.
// It wraps and centres the words in a shape for the bridge; set before the editor can mount.
let convertSkeleton: ConvertSkeleton = () => [];
// Fills in what the bridge leaves out (a text's line height, for one). Excalidraw
// does this itself for `initialData`, not for `updateScene`.
let restore: (elements: readonly unknown[], local: null) => readonly Record<string, unknown>[] = () => [];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const Excalidraw = dynamic<any>(
  async () => {
    ensureExcalidrawAssetPath();
    const mod = await import("@excalidraw/excalidraw");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    await import("@excalidraw/excalidraw/index.css" as string);
    convertSkeleton = mod.convertToExcalidrawElements as ConvertSkeleton;
    restore = mod.restoreElements as typeof restore;
    return mod.Excalidraw as never;
  },
  { ssr: false, loading: () => <div className="text-sm text-text-muted py-12 text-center">Loading editor…</div> },
);

const AUTOSAVE_DEBOUNCE_MS = 1500;
const SAVE_RETRY_MS = 10_000;
/** How often one save starts again because someone else has saved in between. */
const SAVE_TRIES = 5;
const FONT_SETTLE_MS = 100;
const IMAGE_FAILED = "An image could not be saved and will be gone when you reload. Try a smaller one, as PNG or JPG.";
const BOARD_TOO_BIG = "This board is too big to save. Remove or replace an image: until then, your changes are not saved.";

type SaveState = "saved" | "saving" | "unsaved";

type CanvasState = Partial<
  Pick<AppState, "newElement" | "multiElement" | "resizingElement" | "isResizing" | "isRotating" | "isCropping" | "selectedElementsAreBeingDragged">
> & { selectedElementIds?: Record<string, true>; editingTextElement?: { id: string } | null };

/**
 * A shape is being drawn, moved or resized. Excalidraw goes on working on the
 * element it began with: one put in its place keeps the size of that moment.
 */
const isInHand = (s: CanvasState | undefined): boolean =>
  Boolean(s && (s.newElement || s.multiElement || s.resizingElement || s.isResizing || s.isRotating || s.isCropping || s.selectedElementsAreBeingDragged));

// Minimal slice of ExcalidrawImperativeAPI this component actually calls.
// See apps/web/src/lib/excalidraw-collab-api.md (feature 066 Task 5 spike) for
// the full confirmed shape — updateScene's collaborators arg is a
// Map<SocketId, Collaborator>, not an array or record.
type ExcalidrawAPILike = {
  updateScene: (data: { collaborators?: Map<SocketId, Collaborator>; elements?: unknown[] }) => void;
  getAppState?: () => CanvasState;
  getSceneElements?: () => readonly Record<string, unknown>[];
  getFiles?: () => Record<string, { dataURL?: string } | undefined>;
  addFiles?: (files: CanvasFile[]) => void;
};

type Props = {
  whiteboard: Whiteboard;
  readOnly?: boolean;
  onSaveStateChange?: (state: SaveState) => void;
  /** When true, fills the parent container height (used by the standalone editor page). Default: 600px fixed height. */
  fillHeight?: boolean;
};

/** Someone else has saved the board since the revision this save is based on. */
const isStale = (err: unknown): boolean => err instanceof ApiError && err.code === "STALE_SCENE";

export function WhiteboardEditor({ whiteboard, readOnly, onSaveStateChange, fillHeight }: Props) {
  const replaceScene = useReplaceScene(whiteboard.id);
  const openVersions = useVersionsStore((s) => s.open);
  const { others, sendPresence } = useWhiteboardRoom(whiteboard.id);
  const [saveState, setSaveStateLocal] = useState<SaveState>("saved");
  // The board as the server has it, as far as this tab knows.
  const serverRef = useRef<{ scene: Scene; revision: number }>({ scene: whiteboard.scene, revision: whiteboard.sceneRevision });
  // This person's changes: those not sent yet, and those in a request without an answer.
  const editsRef = useRef<SceneEdits>(noEdits());
  const sendingRef = useRef<SceneEdits | null>(null);
  const saveAgainRef = useRef(false);
  // The two together: what the canvas shows and a save sends.
  const sceneRef = useRef<Scene>(whiteboard.scene);
  const debounceRef = useRef<NodeJS.Timeout | null>(null);
  const apiRef = useRef<ExcalidrawAPILike | null>(null);
  // What the canvas holds, as it would be saved. `onChange` also fires for a
  // selection, a scroll, every re-render of this component (a save causes one)
  // and our own `updateScene` calls: only content that differs from this is an
  // edit. Null until the board's own content has been reported once.
  const contentRef = useRef<SceneContent | null>(null);
  const [images] = useState(() => new WhiteboardImages());
  const [notice, setNotice] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const lastElementsRef = useRef<readonly Record<string, unknown>[]>([]);
  // An empty map after an empty map is no change worth a canvas update.
  const hadCollaboratorsRef = useRef(false);
  // The canvas lacks a change of someone else until this person lets go of a shape.
  const showLaterRef = useRef(false);

  // Runs at every move of the pointer, so an image counts by its short id, not by its bytes.
  const contentOf = useCallback(
    (scene: Scene) =>
      contentOfScene(scene, (element) =>
        JSON.stringify(element, (key, value: unknown) => (key === "imageData" && typeof value === "string" ? images.fileIdOf(value) : value)),
      ),
    [images],
  );

  // A function: Excalidraw calls it when it mounts, so after it has loaded. By
  // then `sceneRef` may hold a change someone else made in the meantime.
  const initialData = useMemo(
    () => () => ({
      ...platformToExcalidraw(sceneRef.current, { convert: convertSkeleton, fileIdOf: (data) => images.fileIdOf(data) }),
      files: Object.fromEntries(images.filesOf(sceneRef.current).map((file) => [file.id, file])),
      libraryItems: DEFAULT_LIBRARY_ITEMS,
    }),
    [whiteboard.id],
  );

  const setSaveState = useCallback(
    (s: SaveState) => {
      setSaveStateLocal(s);
      onSaveStateChange?.(s);
    },
    [onSaveStateChange],
  );

  /** Puts the server's board and this person's changes together, and draws the result when it differs. */
  const combine = useCallback(() => {
    const before = sceneRef.current;
    const sending = sendingRef.current;
    const next = applyEdits(sending ? applyEdits(serverRef.current.scene, sending) : serverRef.current.scene, editsRef.current);
    sceneRef.current = next;
    if (mountedRef.current && !sameContent(contentOf(before), contentOf(next))) showSceneRef.current();
  }, [contentOf]);

  /** Fetches the board as it is on the server now: this tab has missed something. */
  const catchUp = useCallback(async () => {
    const fresh = await api.get<Whiteboard>(apiPath`/whiteboards/${whiteboard.id}`);
    if (fresh.sceneRevision < serverRef.current.revision) return;
    serverRef.current = { scene: fresh.scene, revision: fresh.sceneRevision };
    combine();
  }, [combine, whiteboard.id]);
  const catchUpQuietly = useCallback(() => {
    // A save finds out by itself that the board is behind, so nothing is lost when this fails.
    // eslint-disable-next-line no-console
    catchUp().catch((err: unknown) => console.warn("Whiteboard could not be refreshed:", err));
  }, [catchUp]);

  const persist = useCallback(
    async () => {
      debounceRef.current = null;
      if (sendingRef.current) {
        // One save at a time: a second one would be based on a board that is about to change.
        saveAgainRef.current = true;
        return;
      }
      try {
        setSaveState("saving");
        for (let tries = 1; ; tries++) {
          sendingRef.current = joinEdits(sendingRef.current ?? noEdits(), editsRef.current);
          editsRef.current = noEdits();
          const { revision } = serverRef.current;
          const sent = sceneRef.current;
          try {
            // `ifRevision`: the whole board is sent, so a board that lacks someone
            // else's change must be refused, or their change would be deleted.
            const saved = await replaceScene.mutateAsync({ scene: sent, ifRevision: revision, wordsInShapes: true });
            if (saved.revision > serverRef.current.revision) serverRef.current = { scene: sent, revision: saved.revision };
            break;
          } catch (err) {
            if (!isStale(err) || tries >= SAVE_TRIES) throw err;
            await catchUp();
          }
        }
        sendingRef.current = null;
        combine();
        if (!debounceRef.current && !hasEdits(editsRef.current)) setSaveState("saved");
        setNotice((n) => (n === BOARD_TOO_BIG ? null : n));
      } catch (err) {
        editsRef.current = joinEdits(sendingRef.current ?? noEdits(), editsRef.current);
        sendingRef.current = null;
        // eslint-disable-next-line no-console
        console.error("Whiteboard save failed:", err);
        setSaveState("unsaved");
        // Refused by the API: the same board would be refused again.
        const refused = err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 429 && !isStale(err);
        if (refused && (err.status === 413 || /_TOO_LARGE$/.test(err.code))) setNotice(BOARD_TOO_BIG);
        if (mountedRef.current && !refused) debounceRef.current ??= setTimeout(() => void persistRef.current(), SAVE_RETRY_MS);
      }
      const again = saveAgainRef.current;
      saveAgainRef.current = false;
      if (again && !debounceRef.current && hasEdits(editsRef.current)) await persistRef.current();
    },
    [catchUp, combine, replaceScene, setSaveState],
  );
  const persistRef = useRef(persist);
  persistRef.current = persist;

  const handleChange = useCallback(
    (elements: readonly Record<string, unknown>[], _appState: unknown, files?: Record<string, { dataURL?: string } | undefined>) => {
      if (showLaterRef.current && !isInHand(apiRef.current?.getAppState?.())) {
        showLaterRef.current = false;
        // After this call: what was just drawn has to be taken in first.
        queueMicrotask(() => {
          if (mountedRef.current) showSceneRef.current();
        });
      }
      if (readOnly) return;
      if (mountedRef.current) lastElementsRef.current = elements;
      const waiting = images.collect(elements, files ?? {}, {
        ready: () => {
          // The person may have left the board by now: then the image is saved without the canvas.
          const onCanvas = mountedRef.current ? apiRef.current?.getSceneElements?.() : undefined;
          handleChangeRef.current(onCanvas ?? lastElementsRef.current, null);
          if (!debounceRef.current) setSaveState("saved"); // deleted again in the meantime
        },
        failed: () => setNotice(IMAGE_FAILED),
      });
      if (waiting) setSaveState("unsaved");
      const next = excalidrawToPlatform([...elements], sceneRef.current, (id) => images.get(id));
      const content = contentOf(next);
      const before = contentRef.current;
      contentRef.current = content;
      if (before === null) return;
      const edits = editsBetween(before, content, next);
      if (!hasEdits(edits)) return;
      editsRef.current = joinEdits(editsRef.current, edits);
      sceneRef.current = applyEdits(sceneRef.current, edits);
      setSaveState("unsaved");
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        void persist();
      }, AUTOSAVE_DEBOUNCE_MS);
    },
    [contentOf, images, persist, readOnly, setSaveState],
  );
  const handleChangeRef = useRef(handleChange);
  handleChangeRef.current = handleChange;

  useEffect(() => {
    mountedRef.current = true;
    // Leaving within the delay: save now, or the last words typed are gone.
    const saveNow = () => {
      if (!debounceRef.current) return;
      clearTimeout(debounceRef.current);
      void persistRef.current();
    };
    window.addEventListener("pagehide", saveNow);
    return () => {
      mountedRef.current = false;
      window.removeEventListener("pagehide", saveNow);
      saveNow();
    };
  }, []);

  /** Draws `sceneRef` on the canvas. v1: the whole board, not the elements that differ. */
  const showScene = useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    showLaterRef.current = isInHand(api.getAppState?.());
    if (showLaterRef.current) return;
    const current = api.getSceneElements?.() ?? [];
    const drawn = platformToExcalidraw(sceneRef.current, { convert: convertSkeleton, current, fileIdOf: (data) => images.fileIdOf(data) });
    // An image still being made smaller is on the canvas only.
    const known = new Set(sceneRef.current.shapes.map((s) => s.id));
    const unsaved = current.filter((el) => el.type === "image" && !known.has(el.id as string) && !images.get(el.fileId));
    // A text box that is open has no words yet, and `restore` removes empty texts.
    const open = api.getAppState?.().editingTextElement?.id;
    const elements = restore([...drawn.elements, ...unsaved], null).map((el) => (el.id === open ? { ...el, isDeleted: false } : el));
    contentRef.current = contentOf(excalidrawToPlatform(elements, sceneRef.current, (id) => images.get(id)));
    api.updateScene({ elements });
    const there = api.getFiles?.() ?? {};
    const missing = images.filesOf(sceneRef.current).filter((file) => !there[file.id]);
    if (missing.length > 0) api.addFiles?.(missing);
  }, [contentOf, images]);
  const showSceneRef = useRef(showScene);
  showSceneRef.current = showScene;

  // The editor's fonts arrive after it has mounted. Words in shapes were wrapped
  // by the widths of a stand-in until then, so they are laid out once more.
  useEffect(() => {
    const fonts = document.fonts as FontFaceSet | undefined;
    if (!fonts?.addEventListener) return;
    let timer: NodeJS.Timeout | undefined;
    const onLoaded = () => {
      clearTimeout(timer);
      // Excalidraw forgets the widths it measured a moment after this event.
      timer = setTimeout(() => {
        if (contentRef.current !== null && !apiRef.current?.getAppState?.().editingTextElement) showScene();
      }, FONT_SETTLE_MS);
    };
    fonts.addEventListener("loadingdone", onLoaded);
    return () => {
      clearTimeout(timer);
      fonts.removeEventListener("loadingdone", onLoaded);
    };
  }, [showScene]);

  // Feature 066: apply remote collaborator cursors to the Excalidraw scene
  // whenever presence changes. `updateScene` takes the whole map each call —
  // there is no merge/patch variant (see excalidraw-collab-api.md §3).
  useEffect(() => {
    if (!apiRef.current) return;
    const entries = Object.entries(others);
    if (entries.length === 0 && !hadCollaboratorsRef.current) return;
    hadCollaboratorsRef.current = entries.length > 0;
    const collaborators = new Map<SocketId, Collaborator>(
      entries.map(([userId, u]) => [
        userId as SocketId,
        {
          pointer: { x: u.x, y: u.y, tool: "pointer" },
          username: u.name,
          color: { background: u.color, stroke: u.color },
        },
      ]),
    );
    apiRef.current.updateScene({ collaborators });
  }, [others]);

  // Feature 066 Phase 2: apply remote scene mutations (from other tabs/users,
  // or MCP tools) live. `X-Socket-Id` on the outbound PUT (see useReplaceScene)
  // means our own writes never echo back here — only genuinely remote deltas
  // arrive. This is an inbound sync, not a local edit: no persist/save-state.
  useSocketEvent("whiteboard:scene_changed", (data: Record<string, unknown>) => {
    const payload = data as { whiteboardId?: string; actorId?: string; delta?: SceneDelta; revision?: number };
    if (payload.whiteboardId !== whiteboard.id || !payload.delta) return;
    const { delta, revision } = payload;
    const known = serverRef.current;
    if (revision !== undefined && revision <= known.revision) return;
    const isWhole = delta.kind === "scene_replaced";
    // Some writers send no scene, and a number left out means a change that never arrived here.
    if (isWhole ? !delta.scene : revision !== undefined && revision > known.revision + 1) {
      catchUpQuietly();
      return;
    }
    // Without a number (the assistant's tools) the known one stays: the next save is
    // then refused and fetches the board first.
    serverRef.current = { scene: applyDeltaToScene(known.scene, delta), revision: revision ?? known.revision };
    // No canvas yet: the change still counts, or our next save would undo it.
    combine();
  });

  // Changes made while there was no connection were never sent to this tab.
  useSocketEvent("connect", catchUpQuietly);

  return (
    <div className={`relative w-full ${fillHeight ? "h-full" : "h-[600px]"} rounded-lg border border-border overflow-hidden bg-white`} data-save-state={saveState}>
      <Excalidraw
        initialData={initialData}
        onChange={handleChange}
        onPointerUpdate={(p: { pointer: { x: number; y: number; tool: "pointer" | "laser" } }) =>
          sendPresence({
            x: p.pointer.x,
            y: p.pointer.y,
            selectedIds: Object.keys(apiRef.current?.getAppState?.().selectedElementIds ?? {}),
          })
        }
        viewModeEnabled={readOnly}
        // Beside the editor's own "Library" button, not on top of it.
        renderTopRightUI={() => (
          <button
            type="button"
            onClick={() =>
              openVersions(whiteboard.kind === "diagram" ? "DIAGRAM" : "WHITEBOARD", whiteboard.id)
            }
            title="Version history"
            aria-label="Open version history"
            className="flex items-center gap-1 px-2 py-1 text-xs rounded-md border border-border bg-surface text-text-muted hover:text-text hover:bg-surface-2 shadow-sm transition-colors"
          >
            <History size={13} />
            History
          </button>
        )}
        libraryReturnUrl={
          typeof window !== "undefined"
            ? window.location.origin + window.location.pathname
            : undefined
        }
        excalidrawAPI={(api: unknown) => {
          apiRef.current = api as ExcalidrawAPILike;
        }}
      />
      {notice && (
        <p role="alert" className="absolute bottom-16 left-1/2 z-10 max-w-md -translate-x-1/2 rounded-md border border-danger bg-surface px-3 py-2 text-sm text-text shadow-sm">
          {notice}
        </p>
      )}
    </div>
  );
}
