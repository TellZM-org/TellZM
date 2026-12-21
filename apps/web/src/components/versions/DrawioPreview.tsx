"use client";

import { useEffect, useRef } from "react";
import { useDrawioOrigin } from "../../hooks/useDrawioOrigin";

/**
 * Read-only embedded drawio preview for a snapshotted diagram version.
 *
 * Mirrors the postMessage protocol used by `DrawioEditor`:
 *   - drawio sends `{ event: "configure" }` → respond with `{ action: "configure", config: { compressXml: false } }`
 *   - drawio sends `{ event: "init" }` → respond with `{ action: "load", autosave: 0, editable: false, xml }`
 *
 * The iframe URL flags (`chrome=0`, `ui=atlas`, `dark=0`) together with
 * `editable: false` produce a fully read-only canvas with no toolbars.
 */
type Props = { drawioXml: string };

export function DrawioPreview({ drawioXml }: Props) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const drawioOrigin = useDrawioOrigin();

  useEffect(() => {
    function handler(ev: MessageEvent) {
      // Only accept messages from the configured drawio origin
      if (!drawioOrigin || ev.origin !== drawioOrigin) return;
      let data: { event?: string } | null = null;
      try {
        // drawio versions vary — some send a JSON string, others a raw object
        data = typeof ev.data === "string" ? JSON.parse(ev.data) : (ev.data as { event?: string });
      } catch {
        return;
      }
      if (!data || typeof data !== "object" || !("event" in data)) return;
      const win = iframeRef.current?.contentWindow;
      if (!win) return;

      if (data.event === "configure") {
        win.postMessage(
          JSON.stringify({ action: "configure", config: { compressXml: false } }),
          "*",
        );
      } else if (data.event === "init") {
        win.postMessage(
          JSON.stringify({ action: "load", autosave: 0, editable: false, xml: drawioXml }),
          "*",
        );
      }
    }
    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, [drawioXml, drawioOrigin]);

  const embedUrl = (() => {
    const params = new URLSearchParams({
      embed: "1",
      proto: "json",
      spin: "1",
      // `chromeless=1` is drawio's dedicated viewer-mode flag — it removes
      // the menubar/toolbar entirely (atlas/min UI flags don't hide the
      // menubar on their own). Combined with `editable: false` in the load
      // action, this gives a true canvas-only embed.
      chromeless: "1",
      chrome: "0",
      ui: "min",
      dark: "0",
    });
    return `${drawioOrigin}/?${params.toString()}`;
  })();

  if (!drawioOrigin) {
    return (
      <div className="flex items-center justify-center w-full h-full text-sm text-text-muted" role="status">
        The diagram editor is not set up.
      </div>
    );
  }

  // Self-hosted drawio's embed mode shows a menubar regardless of `chrome=0`,
  // `chromeless=1`, `ui=min` — that menubar is structurally part of the
  // editor UI. Crop it visually by positioning the iframe ~36px above the
  // container with overflow:hidden — the canvas keeps the full pane and
  // the menubar simply isn't visible.
  const MENUBAR_PX = 36;

  return (
    <div className="relative w-full h-full overflow-hidden bg-white">
      <iframe
        ref={iframeRef}
        src={embedUrl}
        style={{
          position: "absolute",
          top: `-${MENUBAR_PX}px`,
          left: 0,
          width: "100%",
          height: `calc(100% + ${MENUBAR_PX}px)`,
          border: "none",
        }}
        title="Diagram version preview"
        allow="fullscreen"
      />
    </div>
  );
}
