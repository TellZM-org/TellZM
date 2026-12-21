import { ImageResponse } from "next/og";
import { PRODUCT_DESCRIPTION, PRODUCT_NAME } from "@axon/shared-types";
import { getSiteOrigin } from "../src/lib/site-url";

export const alt = `${PRODUCT_NAME} — ${PRODUCT_DESCRIPTION}`;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/**
 * Default OpenGraph / link-preview image (spec 078 T183).
 *
 * Rendered server-side via `next/og` (Satori), where CSS stylesheets and
 * variables are not available; colours match the dark palette in
 * `app/globals.css` (#0F0F0F bg, #1A1A1A surface, #2E2E2E border, #F2F2F0 text,
 * #888884 muted, #7C6FF7 accent).
 */
export default function OpenGraphImage() {
  const host = new URL(getSiteOrigin()).host;
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "64px 72px",
          background: "#0F0F0F",
          color: "#F2F2F0",
          fontFamily: "sans-serif",
        }}
      >
        {/* Top brand mark */}
        <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 5,
              padding: 10,
              borderRadius: 12,
              background: "#1A1A1A",
              border: "1px solid #2E2E2E",
            }}
          >
            <div style={{ display: "flex", gap: 5 }}>
              <div
                style={{
                  width: 12,
                  height: 12,
                  borderRadius: 3,
                  background: "#7C6FF7",
                }}
              />
              <div
                style={{
                  width: 12,
                  height: 12,
                  borderRadius: 3,
                  background: "rgba(124, 111, 247, 0.55)",
                }}
              />
            </div>
            <div style={{ display: "flex", gap: 5 }}>
              <div
                style={{
                  width: 12,
                  height: 12,
                  borderRadius: 3,
                  background: "rgba(124, 111, 247, 0.55)",
                }}
              />
              <div
                style={{
                  width: 12,
                  height: 12,
                  borderRadius: 3,
                  background: "rgba(124, 111, 247, 0.25)",
                }}
              />
            </div>
          </div>
          <span
            style={{
              fontSize: 32,
              fontWeight: 600,
              letterSpacing: "-0.02em",
              color: "#F2F2F0",
            }}
          >
            {PRODUCT_NAME}
          </span>
        </div>

        {/* Center headline */}
        <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
          <div
            style={{
              fontSize: 52,
              fontWeight: 600,
              lineHeight: 1.12,
              letterSpacing: "-0.03em",
              color: "#F2F2F0",
              maxWidth: 960,
            }}
          >
            {PRODUCT_DESCRIPTION}
          </div>
        </div>

        {/* Footer bar */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            borderTop: "1px solid #2E2E2E",
            paddingTop: 24,
            fontSize: 22,
            color: "#888884",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <div
              style={{
                width: 10,
                height: 10,
                borderRadius: 999,
                background: "#7C6FF7",
              }}
            />
            <span>{host}</span>
          </div>
          <span style={{ color: "#7C6FF7" }}>Workspace · Data · MCP</span>
        </div>
      </div>
    ),
    { ...size },
  );
}
