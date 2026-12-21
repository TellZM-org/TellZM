import type { PublicPath } from "./ports.js";
import { getLoadedEdition } from "./load.js";

export function matchesPublicPath(
  paths: PublicPath[],
  method: string,
  url: string,
  pattern?: string,
): boolean {
  for (const entry of paths) {
    if (entry.kind === "exact" && entry.method === method && url === entry.path) {
      return true;
    }
    if (entry.kind === "prefix" && url.startsWith(entry.path)) {
      return true;
    }
    if (entry.kind === "pattern" && pattern !== undefined) {
      if (entry.method === method && entry.pattern === pattern) return true;
    }
  }
  return false;
}

/** Anonymous routes contributed by loaded edition modules (read at call time). */
export function isEditionPublicRoute(method: string, url: string, pattern?: string): boolean {
  const { publicPaths } = getLoadedEdition();
  return matchesPublicPath(publicPaths, method, url, pattern);
}
