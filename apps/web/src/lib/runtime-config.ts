/** Settings of the installation that the browser needs (spec 081 T075). */
import { runtimeSite } from "@edition/runtime-site";
import type { RuntimeConfig } from "../edition-types/runtime-site";

declare global {
  interface Window {
    __TELLZM_RUNTIME__?: RuntimeConfig;
  }
}

const SOURCE = "https://github.com/TellZM-org/tellzm";

/** Read on the server, at each request. Nothing secret may be added: it is sent to everybody. */
export function readRuntimeConfig(): RuntimeConfig {
  const defaults = runtimeSite.defaults();
  const publicUrl = process.env["APP_URL"]?.trim() || defaults.publicUrl;
  const version = process.env["TELLZM_VERSION"]?.trim() || defaults.version;
  return {
    drawioOrigin: process.env["DRAWIO_ORIGIN"]?.trim() || defaults.drawioOrigin,
    publicUrl,
    mcpUrl:
      process.env["MCP_PUBLIC_ORIGIN"]?.trim() ||
      defaults.mcpUrl ||
      (publicUrl ? `${publicUrl.replace(/\/+$/, "")}/mcp` : null),
    mailAvailable: Boolean(process.env["MAIL_AVAILABLE"]?.trim()) || defaults.mailAvailable,
    version,
    // Whoever changes the code says where their version is.
    sourceUrl: process.env["SOURCE_URL"]?.trim() || (version ? `${SOURCE}/tree/v${version}` : SOURCE),
  };
}

/** `<` is escaped so that no value can end the script early. */
export function runtimeConfigScript(config: RuntimeConfig): string {
  return `window.__TELLZM_RUNTIME__=${JSON.stringify(config).replace(/</g, "\\u003c")};`;
}

/** In the browser: what /runtime-config.js said, else the values of the build. */
export function getRuntimeConfig(): RuntimeConfig {
  if (typeof window === "undefined") return readRuntimeConfig();
  return window.__TELLZM_RUNTIME__ ?? { ...runtimeSite.defaults(), sourceUrl: SOURCE };
}
