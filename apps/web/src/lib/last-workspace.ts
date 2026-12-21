/**
 * Persist the workspace slug the user most recently visited so the root
 * route (`/`) can route them straight back to it on the next sign-in.
 *
 * Storage: localStorage, key `tellzm:lastWorkspaceSlug`. Per-browser, no
 * server round-trip — the existing `/users/me` payload doesn't carry a
 * "preferred workspace" field and adding one isn't worth a schema change
 * for a UX nicety.
 */

const STORAGE_KEY = "tellzm:lastWorkspaceSlug";

export function getLastWorkspaceSlug(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setLastWorkspaceSlug(slug: string): void {
  if (typeof window === "undefined") return;
  if (!slug) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, slug);
  } catch {
    // localStorage can throw in private browsing or quota-full — silent fail
  }
}

export function clearLastWorkspaceSlug(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* silent */
  }
}

/**
 * Pick the workspace to redirect to from the user's full workspace list.
 * Rules:
 *   - 0 workspaces → null (caller should send to /onboarding)
 *   - 1 workspace  → that workspace's slug, regardless of localStorage
 *   - 2+ workspaces:
 *       - if the last-used slug is still in the list → return it
 *       - else → first workspace in the list (server's order)
 */
export function pickDefaultWorkspaceSlug(
  workspaces: Array<{ slug: string }> | undefined,
): string | null {
  if (!workspaces || workspaces.length === 0) return null;
  if (workspaces.length === 1) return workspaces[0]!.slug;

  const last = getLastWorkspaceSlug();
  if (last && workspaces.some((w) => w.slug === last)) return last;

  return workspaces[0]!.slug;
}
