import { ImageResponse } from "next/og";

export const size = { width: 32, height: 32 };
export const contentType = "image/png";

/**
 * Site favicon (spec 078 T183).
 *
 * Rendered by Next.js / Satori (`next/og`), which rasterises server-side JSX
 * without CSS stylesheets or custom properties, so the dark-theme palette
 * values from `app/globals.css` (#0F0F0F bg, #7C6FF7 accent) are used inline.
 */
export default function Icon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#0F0F0F",
          borderRadius: 7,
        }}
      >
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 3,
          }}
        >
          <div style={{ display: "flex", gap: 3 }}>
            <div
              style={{
                width: 8,
                height: 8,
                borderRadius: 2,
                background: "#7C6FF7",
              }}
            />
            <div
              style={{
                width: 8,
                height: 8,
                borderRadius: 2,
                background: "rgba(124, 111, 247, 0.55)",
              }}
            />
          </div>
          <div style={{ display: "flex", gap: 3 }}>
            <div
              style={{
                width: 8,
                height: 8,
                borderRadius: 2,
                background: "rgba(124, 111, 247, 0.55)",
              }}
            />
            <div
              style={{
                width: 8,
                height: 8,
                borderRadius: 2,
                background: "rgba(124, 111, 247, 0.25)",
              }}
            />
          </div>
        </div>
      </div>
    ),
    { ...size },
  );
}
