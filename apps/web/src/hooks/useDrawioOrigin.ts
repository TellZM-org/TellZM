"use client";

import { getRuntimeConfig } from "../lib/runtime-config";

/**
 * Where the diagram editor is served, or null when this installation has none.
 * Always a server of our own or the customer's: never the public
 * embed.diagrams.net, which would get the drawings.
 */
export function useDrawioOrigin(): string | null {
  return getRuntimeConfig().drawioOrigin;
}
