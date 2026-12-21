import type { RuntimeSite } from "../edition-types/runtime-site";

/** One image runs on every domain, so the server tells the browser. */
export const runtimeSite: RuntimeSite = {
  fromServer: true,
  defaults: () => ({ drawioOrigin: null, publicUrl: null, mcpUrl: null, mailAvailable: false, version: null }),
};
