"use client";

import { Suspense } from "react";
import { Providers } from "../../src/lib/providers";

/**
 * The OAuth consent routes live outside the `(app)` group so the app chrome
 * (sidebar, topbar) doesn't wrap them — the consent screen is a standalone
 * full-viewport page. We still need the React Query client + Clerk token
 * bridge, so wrap children in the same Providers used by `(app)/layout.tsx`.
 */
export default function OAuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <Providers>
      <Suspense fallback={null}>{children}</Suspense>
    </Providers>
  );
}
