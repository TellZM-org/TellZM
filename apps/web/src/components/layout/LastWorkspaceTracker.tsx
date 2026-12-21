"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { setLastWorkspaceSlug } from "../../lib/last-workspace";
import { parseRoute } from "../../lib/route-segments";

/**
 * Mounted once inside the (app) layout. Watches the URL and persists the
 * workspace slug to localStorage whenever it changes. Renders nothing.
 *
 * The slug comes from parseRoute: on /<company>/<workspace>/... the first
 * segment is the Company, and saving that (as this once did) meant the next
 * sign-in never found the saved workspace and fell back to the first one.
 */

export function LastWorkspaceTracker() {
  const pathname = usePathname();

  useEffect(() => {
    if (!pathname) return;
    const { workspaceSlug } = parseRoute(pathname);
    if (workspaceSlug) setLastWorkspaceSlug(workspaceSlug);
  }, [pathname]);

  return null;
}
