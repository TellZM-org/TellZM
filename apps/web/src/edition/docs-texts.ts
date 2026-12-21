import { unstable_noStore as noStore } from "next/cache";
import type { DocsTexts } from "../edition-types/docs";
import { readRuntimeConfig } from "../lib/runtime-config";

const host = (url: string) => url.replace(/^https?:\/\//, "");

/** One image runs on every domain, so the addresses are read at each request and never at the build. */
export function docsTexts(): DocsTexts {
  noStore();
  const config = readRuntimeConfig();
  const appUrl = (config.publicUrl ?? "https://<your address>").replace(/\/+$/, "");
  const mcpUrl = config.mcpUrl ?? `${appUrl}/mcp`;
  return {
    appUrl,
    appHost: host(appUrl),
    apiUrl: appUrl, // the addresses for other programs stand beside the app, see the Caddyfile
    mcpUrl,
    mcpHost: host(mcpUrl),
    mcpEndpoint: mcpUrl,
    mcpMetadataUrl: `${appUrl}/.well-known/oauth-protected-resource`,
    planCondition: "",
  };
}
