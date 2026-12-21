import type { SitePort } from "./ports.js";
import { getPort } from "./registry.js";

export function onUserSeen(
  ...args: Parameters<SitePort["onUserSeen"]>
): ReturnType<SitePort["onUserSeen"]> {
  return getPort("site").onUserSeen(...args);
}
