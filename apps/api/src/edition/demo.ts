import type { DemoPort } from "./ports.js";
import { getPort } from "./registry.js";

export type { DemoResolveResult } from "./ports.js";

/** Looked up at each call: the edition is chosen after this module is imported. */
function fromPort<K extends keyof DemoPort>(name: K) {
  return (...args: Parameters<DemoPort[K]>): ReturnType<DemoPort[K]> => {
    const call = getPort("demo")[name] as (
      ...a: Parameters<DemoPort[K]>
    ) => ReturnType<DemoPort[K]>;
    return call(...args);
  };
}

export const resolveToken = fromPort("resolveToken");
export const isDemoUser = fromPort("isDemoUser");
export const isDemoWorkspace = fromPort("isDemoWorkspace");
export const demoSocketsEnabled = fromPort("demoSocketsEnabled");
export const storageLimitBytes = fromPort("storageLimitBytes");
