"use client";

import type { WhiteboardKind } from "@axon/shared-types";
import { mediaUrl } from "../../lib/api-url";

type Props = { url: string | null; alt?: string; className?: string; kind?: WhiteboardKind };

// Thumbnails are served from /thumbnails/<id>.svg by the public route on
// the API host. The `?v=<updatedAt>` cache-buster comes baked into the URL
// from the server, so we hand the string straight to <img> and let the
// browser handle caching + parallel loading.
export function WhiteboardThumbnail({ url, alt, className, kind = "whiteboard" }: Props) {
  if (!url) {
    const emptyLabel = kind === "diagram" ? "Empty diagram" : "Empty whiteboard";
    return (
      <div className={`flex items-center justify-center bg-white border border-border rounded text-xs text-text-muted ${className ?? "w-full h-32"}`}>
        {emptyLabel}
      </div>
    );
  }
  const src = mediaUrl(url);
  return (
    <div className={`overflow-hidden bg-white border border-border rounded ${className ?? "w-full h-32"}`}>
      <img
        src={src}
        alt={alt ?? "Whiteboard thumbnail"}
        loading="lazy"
        className="block w-full h-auto"
      />
    </div>
  );
}
