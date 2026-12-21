import type { Metadata } from "next";
import Script from "next/script";
import { AuthProvider } from "@edition/auth-provider";
import { runtimeSite } from "@edition/runtime-site";
import { PRODUCT_DESCRIPTION, PRODUCT_NAME } from "@axon/shared-types";
import "./globals.css";
import { PRE_PAINT_SCRIPT } from "../src/lib/theme-prepaint";
import { getSiteOrigin } from "../src/lib/site-url";
import { VisitCapture } from "@edition/visit-capture";

export const metadata: Metadata = {
  metadataBase: new URL(getSiteOrigin()),
  title: {
    default: PRODUCT_NAME,
    template: `%s · ${PRODUCT_NAME}`,
  },
  description: PRODUCT_DESCRIPTION,
  openGraph: {
    type: "website",
    siteName: PRODUCT_NAME,
    title: PRODUCT_NAME,
    description: PRODUCT_DESCRIPTION,
  },
  twitter: {
    card: "summary_large_image",
    title: PRODUCT_NAME,
    description: PRODUCT_DESCRIPTION,
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <AuthProvider>
      <html lang="en" suppressHydrationWarning>
        <head>
          {/* MUST remain the first child of <head>: runs synchronously before
              the first paint to apply the stored theme and prevent FOIT/FART
              on cold load (spec FR-006). Subsequent toggles are handled by
              <ThemeProvider> mounted inside Providers (which provides
              QueryClient for the server-preference upsert). */}
          <script dangerouslySetInnerHTML={{ __html: PRE_PAINT_SCRIPT }} />
          {/* Before the app starts, so that the first render already has the values. */}
          {runtimeSite.fromServer ? <Script src="/runtime-config.js" strategy="beforeInteractive" /> : null}
        </head>
        <body>
          {children}
          {/* Spec 078 T182 — first-party acquisition capture on public
              pages: writes the arrival cookie on the first visit only and
              posts the anonymous visit beacon. Renders nothing. */}
          <VisitCapture />
        </body>
      </html>
    </AuthProvider>
  );
}
