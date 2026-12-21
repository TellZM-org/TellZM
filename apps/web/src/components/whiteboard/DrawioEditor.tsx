"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useUser } from "@edition/auth";
import { History } from "lucide-react";
import type { Scene, Whiteboard } from "@axon/shared-types";
import { useReplaceScene, useUpdateWhiteboardThumbnail } from "../../hooks/useWhiteboards";
import { api, ApiError } from "../../lib/api-client";
import { useWhiteboardRoom } from "../../hooks/useWhiteboardRoom";
import { useWhiteboardLock } from "../../hooks/useWhiteboardLock";
import { useDrawioCoedit } from "../../hooks/useDrawioCoedit";
import { DrawioSync, type SaveState } from "../../lib/drawio-sync";
import type { DrawioEditor as EditorMark } from "../../lib/drawio-patch";
import { useVersionsStore } from "../../stores/versions.store";
import { useSocketEvent } from "../../lib/socket";
import { PresenceAvatars } from "./PresenceAvatars";
import { apiPath } from "../../lib/api-path";
import { useDrawioOrigin } from "../../hooks/useDrawioOrigin";

type Props = {
  whiteboard: Whiteboard;
  readOnly?: boolean;
  onSaveStateChange?: (state: SaveState) => void;
  fillHeight?: boolean;
  /** Imperative handle ref — exposes capture-thumbnail-now to the parent. */
  captureHandle?: { current: null | (() => Promise<void>) };
};

/**
 * Decode an SVG payload from a drawio `export` event. drawio versions vary:
 * some return a `data:image/svg+xml;base64,...` URL, some return a
 * `data:image/svg+xml,<urlencoded>` URL, and some return the raw `<svg>`
 * markup directly. Handle all three.
 */
function decodeSvgFromDrawio(payload: string | undefined): string | null {
  if (!payload) return null;
  const trimmed = payload.trim();
  if (trimmed.startsWith("<svg") || trimmed.startsWith("<?xml")) return trimmed;
  if (!trimmed.startsWith("data:image/svg")) return null;
  const commaIdx = trimmed.indexOf(",");
  if (commaIdx < 0) return null;
  const header = trimmed.slice(0, commaIdx);
  const body = trimmed.slice(commaIdx + 1);
  try {
    if (header.includes(";base64")) {
      const binary = atob(body);
      const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
      return new TextDecoder("utf-8").decode(bytes);
    }
    return decodeURIComponent(body);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn("drawio thumbnail decode failed", err);
    return null;
  }
}

/**
 * Strip drawio-specific bloat from an exported SVG so it's small enough to
 * store as a thumbnail. drawio embeds the full mxGraph XML in a
 * `content="..."` attribute on the root <svg> so the SVG can be re-opened
 * in drawio later — that's typically 70-90% of the file size and we don't
 * need it for display purposes.
 */
function compactSvg(svg: string): string {
  // Strip the `content="..."` attribute (the embedded mxGraph XML, with
  // < / > / " escaped to entities, so it never contains an unescaped quote).
  let out = svg.replace(/\scontent="[^"]*"/i, "");
  // Drop lengthy XML processing instructions / DOCTYPE that browsers don't need.
  out = out.replace(/<\?xml[^?]*\?>\s*/i, "");
  out = out.replace(/<!DOCTYPE[^>]*>\s*/i, "");
  return out.trim();
}

const EMPTY_DRAWIO_XML =
  '<mxfile host="embed.diagrams.net" type="embed"><diagram id="default" name="Page-1"><mxGraphModel dx="1000" dy="600" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="850" pageHeight="1100" math="0" shadow="0"><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>';

type DrawioMessage =
  | { event: "init" }
  | { event: "configure" }
  | { event: "load"; xml?: string }
  | { event: "merge"; error?: unknown }
  | { event: "patch"; error?: string }
  | { event: "save"; xml: string; exit: boolean }
  | { event: "autosave"; xml?: string; patch?: unknown; checksum?: string }
  | { event: "exit"; xml?: string }
  | { event: "export"; xml?: string; data?: string; format?: string; exit?: boolean };

/** The part of the Navigation API used here; TypeScript's DOM types do not have it yet. */
type NavigationLike = EventTarget & { traverseTo(key: string): { finished: Promise<unknown> } };
type NavigateEventLike = Event & { navigationType?: string; destination?: { key?: string | null } };

export function DrawioEditor({ whiteboard, readOnly, onSaveStateChange, fillHeight, captureHandle }: Props) {
  const replaceScene = useReplaceScene(whiteboard.id);
  const updateThumbnail = useUpdateWhiteboardThumbnail(whiteboard.id);
  const openVersions = useVersionsStore((s) => s.open);
  const qc = useQueryClient();
  // Feature 066 Phase 1, Task 7: drawio is an opaque iframe — no in-canvas
  // cursors are possible, so this editor gets presence *avatars* only (see
  // PresenceAvatars overlay below). drawio never reports pointer coordinates
  // to us, so there's no per-move sendPresence call here — useWhiteboardRoom
  // itself sends one {x:0,y:0} ping on join, which is what makes this user
  // show up in others' avatar strips.
  const { others } = useWhiteboardRoom(whiteboard.id);
  const { user } = useUser();
  const drawioOrigin = useDrawioOrigin();

  // Feature 068 — several people draw at once: draw.io reports each change as a
  // patch, which goes to the other open editors. Someone who may only view takes
  // part too, but never sends. `degraded` is the way back to one editor at a
  // time, for a canvas that keeps refusing the others' patches. With the live
  // layer off this is a single-person editor.
  const coeditWanted = process.env["NEXT_PUBLIC_REALTIME_ENABLED"] === "true";
  const { sendPatch, sentMark, onRemotePatch, onReplaced, haveAllOf, patchAnswered, markResynced, isDegraded: degraded } =
    useDrawioCoedit(coeditWanted ? whiteboard.id : null);
  const coeditActive = coeditWanted && !degraded;

  // Feature 066 Phase 3 — per-board advisory edit lock, now dormant except in
  // the degraded fallback (`enabled: degraded && !readOnly`). A permission-level
  // `readOnly` viewer never contends for it.
  const lock = useWhiteboardLock(whiteboard.id, {
    enabled: degraded && !readOnly,
    name: user?.firstName ?? null,
  });
  // The effective, moment-to-moment edit capability. In co-edit (and when the
  // flag is off) editing is NOT lock-gated — everyone with edit permission
  // draws at once. Only the degraded fallback makes a non-holder read-only.
  const effectiveReadOnly = readOnly || (degraded && !lock.isHolder);
  const readOnlyRef = useRef(effectiveReadOnly);
  readOnlyRef.current = effectiveReadOnly;
  // Touch devices (tablets) get drawio's touch-optimized interaction model via
  // the `touch=1` embed param — tap-and-hold to select/move shapes and larger
  // handles, instead of the mouse model that makes shapes hard to grab on a
  // finger. `(pointer: coarse)` = the PRIMARY pointer is touch (tablet/phone),
  // so a desktop or a touch-capable laptop with a mouse keeps the mouse model.
  // Read once via a lazy initializer so the iframe src is stable (no remount);
  // SSR-guarded (matchMedia is client-only).
  const [isTouchPrimary] = useState(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(pointer: coarse)").matches,
  );
  const [saveStateLocal, setSaveStateLocal] = useState<SaveState>("saved");
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  /** Set on the browser's Back so unmount waits for an in-progress label commit. */
  const browserBackPendingRef = useRef(false);
  const closingRef = useRef<Promise<void> | null>(null);
  /** Set while a held Back is replayed, so the replay is not held again. */
  const replayingBackRef = useRef(false);
  /** This editor's frame window, kept after the frame is gone so a closing editor ignores other frames. */
  const frameWindowRef = useRef<Window | null>(null);
  /** Resolved when draw.io answers an xml export: the held Back waits for it. */
  const xmlExportWaiterRef = useRef<(() => void) | null>(null);
  // Keep the most recent base scene so updates only touch drawioXml
  const sceneRef = useRef<Scene>(whiteboard.scene);
  sceneRef.current = whiteboard.scene;
  const revisionOfSceneRef = useRef(whiteboard.sceneRevision);
  revisionOfSceneRef.current = whiteboard.sceneRevision;
  // Last thumbnail capture time — debounce thumbnail exports to once every
  // ~10s so we don't hammer the export pipeline on rapid edits.
  const lastThumbAt = useRef<number>(0);
  // Single-flight pending export resolver. We throttle thumbnail requests
  // to once per 10s, so racing requests are not a concern.
  const pendingExportResolver = useRef<((svg: string | null) => void) | null>(null);
  const thumbTimerRef = useRef<number | null>(null);
  // The diagram has changed since its last picture.
  const isPictureOldRef = useRef(false);

  const setSaveState = useCallback(
    (s: SaveState) => {
      setSaveStateLocal(s);
      onSaveStateChange?.(s);
    },
    [onSaveStateChange],
  );

  const sendToIframe = useCallback((msg: Record<string, unknown>) => {
    iframeRef.current?.contentWindow?.postMessage(JSON.stringify(msg), "*");
  }, []);

  // Ask drawio to export the current diagram as plain SVG. Resolves with the
  // SVG string (UTF-8) or null on timeout / decode failure / concurrent call.
  const requestSvgThumbnail = useCallback(async (): Promise<string | null> => {
    if (pendingExportResolver.current) return null; // single-flight
    return await new Promise<string | null>((resolve) => {
      const timeout = window.setTimeout(() => {
        pendingExportResolver.current = null;
        resolve(null);
      }, 5000);
      pendingExportResolver.current = (svg) => {
        window.clearTimeout(timeout);
        pendingExportResolver.current = null;
        resolve(svg);
      };
      sendToIframe({ action: "export", format: "svg" });
    });
  }, [sendToIframe]);

  const pushThumbnailNow = useCallback(async (picture?: string | null) => {
    thumbTimerRef.current = null;
    lastThumbAt.current = Date.now();
    isPictureOldRef.current = false;
    // eslint-disable-next-line no-console
    console.log("[drawio-thumb] requesting export…");
    const raw = picture ?? (await requestSvgThumbnail());
    if (!raw) {
      // eslint-disable-next-line no-console
      console.warn("[drawio-thumb] export returned null (timeout or decode failure)");
      return;
    }
    const rawSize = new Blob([raw]).size;
    const svg = compactSvg(raw);
    const size = new Blob([svg]).size;
    // eslint-disable-next-line no-console
    console.log(`[drawio-thumb] got SVG (${rawSize} bytes raw, ${size} bytes compacted), pushing to /thumbnail`);
    if (size > 1024 * 1024) {
      // eslint-disable-next-line no-console
      console.warn(`[drawio-thumb] SVG too large after compact (${size} > 1MB) — skipping`);
      return;
    }
    try {
      await updateThumbnail.mutateAsync(svg);
      // eslint-disable-next-line no-console
      console.log("[drawio-thumb] saved");
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error("[drawio-thumb] save failed:", err);
    }
  }, [requestSvgThumbnail, updateThumbnail]);

  // After an autosave, request a thumbnail at most once every 10 seconds (trailing).
  const maybePushThumbnail = useCallback(
    async (force = false) => {
      const now = Date.now();
      if (force) {
        if (thumbTimerRef.current) {
          clearTimeout(thumbTimerRef.current);
          thumbTimerRef.current = null;
        }
        await pushThumbnailNow();
        return;
      }
      if (now - lastThumbAt.current >= 10_000) {
        if (thumbTimerRef.current) {
          clearTimeout(thumbTimerRef.current);
          thumbTimerRef.current = null;
        }
        void pushThumbnailNow();
        return;
      }
      if (thumbTimerRef.current) return;
      const delay = 10_000 - (now - lastThumbAt.current);
      thumbTimerRef.current = window.setTimeout(() => {
        void pushThumbnailNow();
      }, delay);
    },
    [pushThumbnailNow],
  );

  // Expose a forced-capture handle to the parent page, so a header button
  // can trigger a thumbnail update on demand.
  if (captureHandle) {
    captureHandle.current = async () => {
      await maybePushThumbnail(true);
    };
  }

  const saveDiagram = async ({ xml, revision }: { xml: string; revision: number }) =>
    // A copy of some seconds ago: its other fields are not used by diagrams.
    await replaceScene.mutateAsync({ scene: { ...sceneRef.current, drawioXml: xml }, ifRevision: revision, editor: sentMark() });

  const loadDiagram = (xml: string) =>
    sendToIframe({
      action: "load",
      autosave: effectiveReadOnly ? 0 : 1,
      // `editable: false` locks the canvas; with `chrome=0` in the address there
      // are no toolbars either.
      editable: !effectiveReadOnly,
      xml,
      // Each change as a patch, without the whole diagram.
      ...(coeditActive ? { diffSync: { patchOnly: true } } : {}),
    });

  // The sync lives as long as the editor and always calls the functions of the last render.
  const ioRef = useRef({ saveDiagram, loadDiagram, setSaveState, maybePushThumbnail, markResynced });
  ioRef.current = { saveDiagram, loadDiagram, setSaveState, maybePushThumbnail, markResynced };
  const [sync] = useState(
    () =>
      new DrawioSync(
        {
          send: sendToIframe,
          load: (xml) => ioRef.current.loadDiagram(xml),
          save: (diagram) => ioRef.current.saveDiagram(diagram),
          fetch: async () => {
            const fresh = await qc.fetchQuery({
              queryKey: ["whiteboards", "detail", whiteboard.id],
              queryFn: async () => await api.get<Whiteboard>(apiPath`/whiteboards/${whiteboard.id}`),
              staleTime: 0, // not a copy of some seconds ago: that is the one just refused
            });
            return { xml: fresh.scene.drawioXml ?? EMPTY_DRAWIO_XML, revision: fresh.sceneRevision };
          },
          onState: (state) => ioRef.current.setSaveState(state),
          onStored: () => {
            ioRef.current.markResynced();
            void ioRef.current.maybePushThumbnail();
          },
          isStale: (err) => err instanceof ApiError && err.code === "STALE_SCENE",
          isFinal: (err) => err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 429 && err.code !== "STALE_SCENE",
        },
        whiteboard.sceneRevision,
      ),
  );

  // Declared before the message listener on purpose: React runs cleanups in declaration order, so this
  // one starts the graceful close first, and the listener below stays until it has finished.
  useEffect(() => {
    sync.start();
    // NOT window `blur`: every click into the canvas takes the focus from this page.
    const onVisibility = () => {
      if (document.visibilityState === "hidden") sync.hide();
    };
    const onPageHide = () => sync.leave();
    // draw.io reports a label only when its field closes, and a press outside the
    // frame does not close it. Its `snapshot` does, and keeps the words.
    const finishLabel = () => {
      if (!iframeRef.current || document.activeElement !== iframeRef.current) return;
      sendToIframe({ action: "snapshot" });
      queueMicrotask(() => sendToIframe({ action: "export", format: "xml" }));
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    // The browser's Back. The page under the diagram is drawn within a few milliseconds, before `popstate`
    // and before draw.io can hand over a label that is still open (measured: `navigate` at 2 ms, the frame
    // removed at 35 ms, `popstate` at 36 ms). So while the frame has the focus the Back is held where it is
    // first seen: the Navigation API's `navigate`, cancelled and done again once the diagram is stored.
    // A browser without that API gets the same hold on `popstate` (capture listeners on the window run
    // before Next's own, and `stopImmediatePropagation` keeps Next from seeing the first one).
    const mayHold = () => {
      const frame = iframeRef.current;
      return !readOnlyRef.current && !!frame && document.activeElement === frame;
    };
    const storeOpenLabel = (): Promise<void> => {
      const exported = new Promise<void>((resolve) => {
        xmlExportWaiterRef.current = resolve;
        window.setTimeout(resolve, 800);
      });
      finishLabel();
      return exported
        .then(() => sync.storeNow(1500))
        .finally(() => {
          xmlExportWaiterRef.current = null;
        });
    };
    const nav = (window as Window & { navigation?: NavigationLike }).navigation;
    let releasedKey: string | null = null;
    const onNavigate = (event: Event) => {
      const e = event as NavigateEventLike;
      if (e.navigationType !== "traverse") return;
      const key = e.destination?.key ?? null;
      if (key !== null && key === releasedKey) {
        releasedKey = null;
        return;
      }
      browserBackPendingRef.current = true;
      if (!e.cancelable || key === null || !mayHold() || !nav) return;
      e.preventDefault();
      void storeOpenLabel().finally(() => {
        releasedKey = key;
        nav.traverseTo(key).finished.catch(() => undefined);
      });
    };
    const onPopstate = (e: PopStateEvent) => {
      if (replayingBackRef.current) return;
      browserBackPendingRef.current = true;
      if (nav || !mayHold()) return;
      e.stopImmediatePropagation();
      const state: unknown = e.state;
      void storeOpenLabel().finally(() => {
        replayingBackRef.current = true;
        try {
          window.dispatchEvent(new PopStateEvent("popstate", { state }));
        } finally {
          replayingBackRef.current = false;
        }
      });
    };
    nav?.addEventListener("navigate", onNavigate);
    window.addEventListener("pointerdown", finishLabel, true);
    window.addEventListener("popstate", onPopstate, true);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pointerdown", finishLabel, true);
      window.removeEventListener("popstate", onPopstate, true);
      nav?.removeEventListener("navigate", onNavigate);
      if (thumbTimerRef.current) clearTimeout(thumbTimerRef.current);
      thumbTimerRef.current = null;
      if (browserBackPendingRef.current) {
        closingRef.current = sync.gracefulClose(finishLabel, 500);
      } else {
        finishLabel();
        sync.close();
        closingRef.current = null;
      }
    };
  }, [sync, sendToIframe]);

  useEffect(() => {
    function handler(ev: MessageEvent) {
      // Only accept messages from the configured drawio origin
      if (!drawioOrigin || ev.origin !== drawioOrigin) return;
      // ...and from this editor's own frame. Every diagram frame has that origin: an editor still closing
      // (its last save takes up to about 2 s) must not take the next diagram's messages for its own.
      const own = iframeRef.current?.contentWindow ?? null;
      if (own) frameWindowRef.current = own;
      if (frameWindowRef.current && ev.source !== frameWindowRef.current) return;
      let data: DrawioMessage | null = null;
      try {
        data = typeof ev.data === "string" ? (JSON.parse(ev.data) as DrawioMessage) : (ev.data as DrawioMessage);
      } catch {
        return;
      }
      if (!data || typeof data !== "object" || !("event" in data)) return;

      if (data.event === "configure") {
        // drawio requested configuration before initializing. Acknowledge with
        // a minimal config so it proceeds to send `init`.
        sendToIframe({
          action: "configure",
          config: { compressXml: false, defaultEdgeStyle: { edgeStyle: "orthogonalEdgeStyle" } },
        });
      } else if (data.event === "init") {
        sync.open(sceneRef.current.drawioXml ?? EMPTY_DRAWIO_XML, revisionOfSceneRef.current);
        // Capture a thumbnail shortly after first render, so even existing
        // diagrams that the user just opens (no edits) get a thumbnail.
        if (!effectiveReadOnly) {
          window.setTimeout(() => void maybePushThumbnail(), 2500);
        }
      } else if (data.event === "load") {
        sync.loaded();
      } else if (data.event === "merge") {
        sync.merged(data.error === undefined);
      } else if (data.event === "patch") {
        sync.answered();
        if (patchAnswered(data.error === undefined)) sync.othersStored(undefined, false);
      } else if (data.event === "autosave" && !effectiveReadOnly) {
        isPictureOldRef.current = true;
        if (coeditActive && data.patch !== undefined) {
          sendPatch({ patch: data.patch, checksum: data.checksum ?? "" });
          sync.edited({ patch: data.patch });
        } else if (data.xml) {
          sync.edited({ xml: data.xml });
        }
      } else if (data.event === "save" && !effectiveReadOnly) {
        if (data.xml) sync.edited({ xml: data.xml });
      } else if (data.event === "export") {
        const exp = data;
        if (exp.format === "xml") {
          if (exp.xml) sync.exported(exp.xml);
          xmlExportWaiterRef.current?.();
          return;
        }
        const resolver = pendingExportResolver.current;
        if (!resolver && exp.exit === false) {
          // The answer to `snapshot`: the person may be leaving, so the picture is not put off.
          if (!isPictureOldRef.current) return;
          if (thumbTimerRef.current) clearTimeout(thumbTimerRef.current);
          void pushThumbnailNow(decodeSvgFromDrawio(exp.data));
          return;
        }
        if (!resolver) {
          if (exp.data) {
            // eslint-disable-next-line no-console
            console.warn("drawio export response received with no pending resolver", { format: exp.format, dataPrefix: exp.data?.slice(0, 60) });
          }
          return;
        }
        const svg = decodeSvgFromDrawio(exp.data);
        resolver(svg);
      }
    }
    window.addEventListener("message", handler);
    return () => {
      void (async () => {
        if (closingRef.current) await closingRef.current;
        window.removeEventListener("message", handler);
      })();
    };
  }, [drawioOrigin, effectiveReadOnly, sendToIframe, maybePushThumbnail, pushThumbnailNow, coeditActive, sendPatch, patchAnswered, sync]);

  useEffect(() => {
    if (!coeditActive) return;
    onRemotePatch((patch) => sync.remote(patch));
    onReplaced(() => sync.replaced());
    return () => {
      onRemotePatch(null);
      onReplaced(null);
    };
  }, [coeditActive, onRemotePatch, onReplaced, sync]);

  // Build the embed URL with sensible flags. `proto=json` enables postMessage
  // protocol; `embed=1` puts the iframe in embedded mode; `spin=1` shows a
  // loading spinner; `libraries=1` enables the shape libraries panel.
  const embedUrl = (() => {
    const params = new URLSearchParams({
      embed: "1",
      proto: "json",
      spin: "1",
      libraries: "1",
      ui: "atlas",
      saveAndExit: "0",
      noSaveBtn: "1",
      noExitBtn: "1",
      // Force light theme regardless of browser dark-mode preference.
      dark: "0",
    });
    if (effectiveReadOnly) params.set("chrome", "0");
    // Force drawio's touch UI on touch-primary devices (tablets) — improves
    // selecting/moving shapes with a finger (SC: tablet touch usability).
    if (isTouchPrimary) params.set("touch", "1");
    return drawioOrigin ? `${drawioOrigin}/?${params.toString()}` : null;
  })();

  // Feature 066 Phase 3 — acquire the lock on open when the board is free.
  // If it's already held by someone else, stay read-only and show the
  // banner; the user can explicitly Take over. Runs (attempts) at most once
  // per mount — a later free-up (someone released it) doesn't auto-grab it
  // out from under a viewer who hasn't asked for it.
  // Feature 068 — only relevant in the degraded fallback: co-editing is the
  // default, so we do NOT auto-acquire a lock. When `degraded` engages (Phase
  // 4) this grabs the free lock on open so a single editor can proceed.
  const acquireAttemptedRef = useRef(false);
  useEffect(() => {
    if (!degraded) return;
    if (readOnly) return;
    if (acquireAttemptedRef.current) return;
    if (lock.holderUserId !== null) return;
    acquireAttemptedRef.current = true;
    lock.acquire();
  }, [degraded, readOnly, lock.holderUserId, lock.acquire]);

  // Feature 066 Phase 3 — live reload for viewers (non-holders), including
  // after MCP-driven edits: when the board's scene changes elsewhere,
  // invalidate the whiteboard query so `whiteboard.scene.drawioXml` picks up
  // the fresh value on the next render, then push it into the (read-only)
  // iframe. Coalesced to at most once/second so a burst of autosaves from
  // the holder doesn't reload on every keystroke.
  const lastInvalidateAtRef = useRef(0);
  const handleSceneChanged = useCallback(
    (data: Record<string, unknown>) => {
      if (data["whiteboardId"] !== whiteboard.id) return;
      const revision = typeof data["revision"] === "number" ? data["revision"] : undefined;
      if (coeditActive) {
        // Without a number it was written as a whole, past the open editors.
        if (revision === undefined) sync.replaced();
        else sync.othersStored(revision, haveAllOf(data["editor"] as EditorMark | undefined));
        return;
      }
      // One editor at a time: who holds the lock draws on, and their next save
      // brings in what was stored in between.
      if (!effectiveReadOnly) return;
      const now = Date.now();
      if (now - lastInvalidateAtRef.current < 1000) return;
      lastInvalidateAtRef.current = now;
      void qc.invalidateQueries({ queryKey: ["whiteboards", "detail", whiteboard.id] });
    },
    [whiteboard.id, coeditActive, effectiveReadOnly, haveAllOf, qc, sync],
  );
  useSocketEvent("whiteboard:scene_changed", handleSceneChanged);

  // Once the invalidated query refetches, `whiteboard.scene.drawioXml`
  // changes on the next render — push it into the iframe if we're a viewer.
  const lastLoadedXmlRef = useRef<string | undefined>(whiteboard.scene.drawioXml);
  useEffect(() => {
    const currentXml = whiteboard.scene.drawioXml;
    if (currentXml === lastLoadedXmlRef.current) return;
    lastLoadedXmlRef.current = currentXml;
    if (!effectiveReadOnly || coeditActive) return;
    sendToIframe({ action: "load", editable: false, autosave: 0, xml: currentXml ?? EMPTY_DRAWIO_XML });
  }, [whiteboard.scene.drawioXml, effectiveReadOnly, coeditActive, sendToIframe]);

  if (!embedUrl) {
    return (
      <div
        className={`flex items-center justify-center w-full ${fillHeight ? "h-full" : "h-[600px]"} rounded-lg border border-border bg-surface-2 text-sm text-text-muted p-6`}
        role="status"
      >
        The diagram editor is not set up. Set DRAWIO_ORIGIN for this installation.
      </div>
    );
  }

  return (
    <div
      className={`relative w-full ${fillHeight ? "h-full" : "h-[600px]"} rounded-lg border border-border overflow-hidden bg-white`}
      data-save-state={saveStateLocal}
    >
      <iframe
        // Feature 066 Phase 3: drawio's `editable` flag is fixed at `init`,
        // so a lock gain/loss (isHolder flip) must remount the iframe to
        // re-init drawio in the correct mode with the current XML. Note a
        // take-over remount discards the displaced holder's unsaved
        // in-flight canvas edits — by design for an advisory take-over.
        key={`${whiteboard.id}:${lock.isHolder}:${coeditActive}`}
        ref={iframeRef}
        src={embedUrl}
        className="w-full h-full border-0"
        title={`drawio editor — ${whiteboard.title}`}
        // Drawio is self-hosted on our own subdomain so we don't need a sandbox
        // for cross-origin defense — the same-origin policy already isolates it.
        // The previous restrictive sandbox blocked drawio's modal-driven init
        // and showed the noscript "Please ensure JavaScript is enabled" fallback.
        allow="clipboard-read; clipboard-write; fullscreen"
      />
      <div className="absolute top-2 left-2 z-10">
        <PresenceAvatars users={Object.values(others)} />
      </div>
      {degraded && !readOnly && !lock.isHolder && lock.holderUserId ? (
        <div className="absolute top-2 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 px-3 py-1.5 text-xs rounded-md border border-border bg-surface text-text shadow-sm">
          <span>{lock.holderName ?? "Someone"} is editing</span>
          <button
            type="button"
            onClick={lock.takeover}
            className="px-2 py-0.5 rounded border border-accent text-accent hover:bg-accent hover:text-white transition-colors"
          >
            Take over
          </button>
        </div>
      ) : null}
      {/* Fix round 1: the acquire-on-open effect only fires once, at mount —
          if the holder later releases (or their heartbeat lapses) while this
          viewer is still open, `lock.holderUserId` goes null and the banner
          above disappears, but nothing re-acquires the now-free lock. Rather
          than auto-grabbing it out from under a passive viewer, surface an
          explicit affordance so they can opt in to becoming the editor. */}
      {degraded && !readOnly && !lock.isHolder && !lock.holderUserId ? (
        <div className="absolute top-2 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 px-3 py-1.5 text-xs rounded-md border border-border bg-surface text-text shadow-sm">
          <button
            type="button"
            onClick={lock.acquire}
            className="px-2 py-0.5 rounded border border-accent text-accent hover:bg-accent hover:text-white transition-colors"
          >
            Start editing
          </button>
        </div>
      ) : null}
      <button
        type="button"
        onClick={() => openVersions("DIAGRAM", whiteboard.id)}
        title="Version history"
        aria-label="Open version history"
        className="absolute top-2 right-2 z-10 flex items-center gap-1 px-2 py-1 text-xs rounded-md border border-border bg-surface text-text-muted hover:text-text hover:bg-surface-2 shadow-sm transition-colors"
      >
        <History size={13} />
        History
      </button>
    </div>
  );
}
