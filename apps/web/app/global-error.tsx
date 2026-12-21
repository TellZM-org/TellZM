"use client";

// App-wide error boundary. Next renders this (replacing the root layout) when an
// uncaught error escapes rendering — e.g. the public-form crash on 2026-09-11,
// which previously showed the bare "Application error: a client-side exception".
// This gives a friendly, recoverable page instead, logs to the console, and
// reports through the real client reporter (sentry.client.config.ts) when a
// browser DSN is configured — a no-op otherwise.
//
// It renders OUTSIDE the root layout and global CSS, so the design tokens
// (light + dark, feature 059 — same values as app/globals.css) and the theme
// pre-paint script are inlined below; styles use the token variables.
import { useEffect } from "react";
import { reportClientError } from "@edition/error-reporting";
import { PRE_PAINT_SCRIPT } from "../src/lib/theme-prepaint";

const THEME_TOKENS_CSS = `
:root {
  --color-bg: #0F0F0F;
  --color-border: #2E2E2E;
  --color-text: #F2F2F0;
  --color-text-muted: #888884;
  --color-accent: #7C6FF7;
  --color-accent-hover: #9389F8;
  color-scheme: dark;
}
html.light {
  --color-bg: #FAFAFA;
  --color-border: #E5E5E5;
  --color-text: #18181B;
  --color-text-muted: #6B7280;
  --color-accent: #6F5FF0;
  --color-accent-hover: #5B4DD9;
  color-scheme: light;
}
.ge-retry:hover { background: var(--color-accent-hover) !important; }
.ge-retry:focus-visible { outline: 2px solid var(--color-accent-hover); outline-offset: 2px; }
`.trim();

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // eslint-disable-next-line no-console
    console.error("[global-error]", error);
    // Reports through the client init when NEXT_PUBLIC_SENTRY_DSN is baked;
    // without a DSN no client exists and captureException is a no-op. The
    // dynamic import keeps the SDK out of the page's critical bundle on
    // unreported builds, and a load failure must never mask the original
    // error with a second unhandled rejection.
    reportClientError(error);
  }, [error]);

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "var(--color-bg)",
          color: "var(--color-text)",
          fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
        }}
      >
        <script dangerouslySetInnerHTML={{ __html: PRE_PAINT_SCRIPT }} />
        <style dangerouslySetInnerHTML={{ __html: THEME_TOKENS_CSS }} />
        <div style={{ maxWidth: 420, padding: 24, textAlign: "center" }}>
          <h1 style={{ fontSize: 18, fontWeight: 600, margin: "0 0 8px" }}>Something went wrong</h1>
          <p style={{ fontSize: 14, color: "var(--color-text-muted)", margin: "0 0 20px", lineHeight: 1.5 }}>
            An unexpected error occurred. You can try again — if it keeps happening, please let us know.
          </p>
          <button
            type="button"
            autoFocus
            onClick={() => reset()}
            className="ge-retry"
            style={{
              padding: "8px 16px",
              fontSize: 14,
              borderRadius: 8,
              border: "1px solid var(--color-border)",
              background: "var(--color-accent)",
              color: "#fff",
              cursor: "pointer",
            }}
          >
            Try again
          </button>
          {error.digest ? (
            <p style={{ fontSize: 11, color: "var(--color-text-muted)", marginTop: 16, opacity: 0.75 }}>
              Reference: {error.digest}
            </p>
          ) : null}
        </div>
      </body>
    </html>
  );
}
