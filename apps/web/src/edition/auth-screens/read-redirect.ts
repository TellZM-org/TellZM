import { safeRedirect } from "../local-auth/safe-redirect";

/** Read `redirect_url` when leaving, not ahead of time in React state. */
export function readRedirectTarget(fallbackRedirectUrl: string): string {
  if (typeof window === "undefined") return fallbackRedirectUrl;
  const params = new URLSearchParams(window.location.search);
  return safeRedirect(params.get("redirect_url"), window.location.origin, fallbackRedirectUrl);
}
